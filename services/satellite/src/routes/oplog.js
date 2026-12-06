import axios from "axios";
import dotenv from "dotenv";
import express from "express";
import { authenticateRequest } from "../middleware/authenticateRequest.js";

dotenv.config();

const router = express.Router();
const FORGE_URL = process.env.FORGE_URL;

// Forwards to forge's operator log routes, passing its status and body through.
function forward(method, path, failure) {
    return async (req, res) => {
        try {
            const response = await axios({
                method,
                url: `${FORGE_URL}/engagement/${encodeURIComponent(req.params.id)}${typeof path === "function" ? path(req) : path}`,
                maxBodyLength: Infinity,
                params: req.query,
                data: method === "post" ? req.body : undefined,
                headers: { Authorization: req.headers.authorization },
            });
            res.status(response.status).json(response.data);
        } catch (error) {
            console.error(`${failure}:`, error.response?.data || error.message);
            if (error.response) {
                res.status(error.response.status).json(error.response.data);
            } else {
                res.status(500).json({ error: failure });
            }
        }
    };
}

// GET /engagement/:id/log - entries, paged with ?after=<seq>&limit=<n>, narrowed with ?kinds=
router.get("/:id/log", authenticateRequest, forward("get", "/log", "Failed to read operator log"));
// POST /engagement/:id/log - append an entry
router.post("/:id/log", authenticateRequest, forward("post", "/log", "Failed to append to operator log"));
// GET /engagement/:id/log/counts - how many entries of each kind
router.get("/:id/log/counts", authenticateRequest, forward("get", "/log/counts", "Failed to count operator log entries"));
// GET /engagement/:id/log/:seq/output - what a captured entry's command printed
router.get("/:id/log/:seq/output", authenticateRequest,
    forward("get", (req) => `/log/${encodeURIComponent(req.params.seq)}/output`, "Failed to read kept output"));
// GET /engagement/:id/log/verify - check the hash chain
router.get("/:id/log/verify", authenticateRequest, forward("get", "/log/verify", "Failed to verify operator log"));

export default router;
