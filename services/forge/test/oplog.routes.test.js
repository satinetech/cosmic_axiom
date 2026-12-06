// The operator log routes over HTTP, against a migrated, disposable MySQL:
//
//   TEST_DATABASE_URL=mysql://user:pass@host:3306/scratch npm test
import { test, describe, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import http from "http";
import express from "express";

const url = process.env.TEST_DATABASE_URL;

describe("/engagement/:id/log", { skip: url ? false : "TEST_DATABASE_URL not set" }, () => {
    let db, server, astral, base, engagement;

    before(async () => {
        // A token verifier answering the way astral's /token/verify does.
        astral = http.createServer((req, res) => {
            const user = req.headers.authorization === "Bearer other" ? "u2" : "u1";
            res.writeHead(200, { "content-type": "application/json" });
            res.end(JSON.stringify({ valid: true, payload: { sub: user, role: "PENTESTER" } }));
        }).listen(0);
        Object.assign(process.env, { DATABASE_URL: url, ASTRAL_URL: `http://127.0.0.1:${astral.address().port}` });
        const { default: routes } = await import("../src/routes/index.js");
        const { PrismaClient } = await import("@prisma/client");
        db = new PrismaClient();
        const app = express();
        app.use("/engagement/:id/log", express.json({ limit: "1mb" }));
        app.use(express.json());
        app.use("/", routes);
        server = app.listen(0);
        base = `http://127.0.0.1:${server.address().port}`;
    });

    after(async () => {
        server?.close();
        astral?.close();
        await db?.$disconnect();
    });

    beforeEach(async () => {
        await db.oplogOutput.deleteMany();
        await db.oplogAttachment.deleteMany();
        await db.operatorLogEntry.deleteMany();
        await db.scope.deleteMany();
        await db.engagement.deleteMany();
        await db.customer.deleteMany();
        const customer = await db.customer.create({ data: { name: "C" } });
        engagement = await db.engagement.create({
            data: { name: "E", startDate: new Date(), customerId: customer.id, scopes: { create: [{ address: "10.0.0.0/24" }] } },
        });
    });

    const call = async (method, path, body, token = "t") => {
        const res = await fetch(base + path, {
            method,
            headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
            body: body && JSON.stringify(body),
        });
        return { status: res.status, body: await res.json() };
    };
    const log = () => `/engagement/${engagement.id}/log`;

    test("an entry is written as the token's user, whatever the body says", async () => {
        const { status, body } = await call("POST", log(), {
            summary: "Scanned the app tier", targetAddress: "10.0.0.12", tool: "nmap", operator: "someone-else",
        });
        assert.equal(status, 201);
        assert.equal(body.operator, "u1");
        assert.equal(body.seq, 1);
        assert.equal(body.scopeVerdict, "IN_SCOPE");
        assert.equal((await call("POST", log(), { summary: "second" }, "other")).body.operator, "u2");
    });

    test("entries come back in order, a page at a time", async () => {
        for (let i = 1; i <= 5; i++) await call("POST", log(), { summary: `entry ${i}` });
        const first = await call("GET", `${log()}?limit=2`);
        assert.deepEqual(first.body.map((e) => e.seq), [1, 2]);
        const next = await call("GET", `${log()}?after=2&limit=2`);
        assert.deepEqual(next.body.map((e) => e.seq), [3, 4]);
        assert.equal((await call("GET", `${log()}?limit=x`)).status, 200);
        assert.equal((await call("GET", `${log()}?after=-1`)).status, 400);
    });

    test("captured entries are written, counted, and left out on request", async () => {
        await call("POST", log(), { summary: "Recon" });
        const captured = await call("POST", log(), { summary: "Shell command on ws-1", kind: "CAPTURED", source: "ws-1 shell", command: "id" });
        assert.equal(captured.status, 201);
        assert.equal(captured.body.source, "ws-1 shell");
        assert.equal((await call("POST", log(), { summary: "x", kind: "CAPTURED" })).body.field, "source");
        const account = await call("POST", log(), { summary: "Confirmed the foothold runs as www-data", writesUpSeq: 2 });
        assert.equal(account.body.writesUpSeq, 2);

        assert.deepEqual((await call("GET", `${log()}/counts`)).body, { ACTION: 2, DECISION: 0, CAPTURED: 1 });
        assert.deepEqual((await call("GET", `${log()}?kinds=ACTION,DECISION`)).body.map((e) => e.seq), [1, 3]);
        assert.deepEqual((await call("GET", `${log()}?kinds=CAPTURED`)).body.map((e) => e.seq), [2]);
        assert.deepEqual((await call("GET", log())).body.map((e) => e.seq), [1, 2, 3]);
        assert.equal((await call("GET", `${log()}?kinds=NOTES`)).status, 400);
    });

    test("what a captured command printed is kept beside the entry, under its hash", async () => {
        const printed = "uid=33(www-data) gid=33(www-data)\n";
        const sha256 = (await import("crypto")).createHash("sha256").update(printed).digest("hex");
        const captured = await call("POST", log(), { summary: "Shell command on ws-1", kind: "CAPTURED", source: "ws-1 shell", command: "id", keptOutput: printed });
        assert.equal(captured.status, 201);
        assert.deepEqual(captured.body.keptOutput, { sha256, bytes: printed.length });
        assert.deepEqual(captured.body.attachments, [{ sha256, label: "output" }]);

        // A page of entries says there is output and how much, never the text.
        const [listed] = (await call("GET", log())).body;
        assert.deepEqual(listed.keptOutput, { sha256, bytes: printed.length });
        assert.equal(listed.output, null);
        assert.deepEqual((await call("GET", `${log()}/1/output`)).body, { seq: 1, sha256, bytes: printed.length, content: printed });

        // Only a captured entry has it, and not without limit.
        assert.equal((await call("POST", log(), { summary: "x", keptOutput: "y" })).body.field, "keptOutput");
        const big = await call("POST", log(), { summary: "x", kind: "CAPTURED", source: "s", keptOutput: "a".repeat(256 * 1024 + 1) });
        assert.equal(big.status, 400);
        assert.equal(big.body.field, "keptOutput");
        await call("POST", log(), { summary: "Recon" });
        assert.equal((await call("GET", `${log()}/2/output`)).status, 404);
        assert.equal((await call("GET", `${log()}/x/output`)).status, 400);

        // Removing the text leaves the chain whole: the entry still holds its hash.
        await db.oplogOutput.deleteMany();
        assert.equal((await call("GET", `${log()}/1/output`)).status, 404);
        assert.equal((await call("GET", `${log()}/verify`)).body.ok, true);
        assert.deepEqual((await call("GET", log())).body[0].attachments, [{ sha256, label: "output" }]);
    });

    test("verification reports the chain and says what it does not prove", async () => {
        await call("POST", log(), { summary: "a" });
        await call("POST", log(), { summary: "b" });
        const ok = await call("GET", `${log()}/verify`);
        assert.equal(ok.body.ok, true);
        assert.equal(ok.body.entries, 2);
        assert.ok(ok.body.lastRecordedAt);
        assert.match(ok.body.limit, /not tamper-proof/);

        await db.$executeRaw`UPDATE OperatorLogEntry SET summary = 'edited' WHERE seq = 1`;
        const broken = await call("GET", `${log()}/verify`);
        assert.equal(broken.body.ok, false);
        assert.equal(broken.body.seq, 1);
    });

    test("bad input is a 400 naming the field; an unknown engagement is a 404", async () => {
        const missing = await call("POST", log(), { command: "id" });
        assert.equal(missing.status, 400);
        assert.equal(missing.body.field, "summary");
        assert.equal((await call("POST", log(), { summary: "x", occurredAt: "nonsense" })).body.field, "occurredAt");
        assert.equal((await call("POST", "/engagement/nope/log", { summary: "x" })).status, 404);
    });

    test("an engagement with a log is kept: 409, not 500", async () => {
        await call("POST", log(), { summary: "a" });
        const res = await call("DELETE", `/engagement/${engagement.id}`);
        assert.equal(res.status, 409);
        assert.ok(await db.engagement.findUnique({ where: { id: engagement.id } }));
    });

    test("an engagement without a log still deletes", async () => {
        assert.equal((await call("DELETE", `/engagement/${engagement.id}`)).status, 200);
    });
});
