-- AlterTable
ALTER TABLE "concept_nodes" ADD COLUMN     "source_pdf_fingerprint" VARCHAR(120);

-- AlterTable
ALTER TABLE "text_annotations" ADD COLUMN     "external_uid" VARCHAR(120);

-- CreateIndex
CREATE INDEX "concept_nodes_lesson_id_source_pdf_fingerprint_idx" ON "concept_nodes"("lesson_id", "source_pdf_fingerprint");

-- CreateIndex
CREATE INDEX "text_annotations_block_id_external_uid_idx" ON "text_annotations"("block_id", "external_uid");
