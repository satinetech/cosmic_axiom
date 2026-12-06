-- What a captured entry's command printed, kept beside the log and not in it.
CREATE TABLE `OplogOutput` (
    `entryId` VARCHAR(191) NOT NULL,
    `sha256` CHAR(64) NOT NULL,
    `bytes` INTEGER NOT NULL,
    `content` MEDIUMTEXT NOT NULL,

    PRIMARY KEY (`entryId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

ALTER TABLE `OplogOutput` ADD CONSTRAINT `OplogOutput_entryId_fkey` FOREIGN KEY (`entryId`) REFERENCES `OperatorLogEntry`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
