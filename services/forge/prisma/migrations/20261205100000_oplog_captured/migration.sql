-- AlterTable
ALTER TABLE `OperatorLogEntry` ADD COLUMN `source` VARCHAR(191) NULL,
    ADD COLUMN `writesUpSeq` INTEGER NULL,
    MODIFY `kind` ENUM('ACTION', 'DECISION', 'CAPTURED') NOT NULL DEFAULT 'ACTION';

-- CreateIndex
CREATE INDEX `OperatorLogEntry_engagementId_kind_seq_idx` ON `OperatorLogEntry`(`engagementId`, `kind`, `seq`);
