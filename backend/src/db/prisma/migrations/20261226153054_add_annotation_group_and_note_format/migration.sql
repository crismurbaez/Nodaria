-- AlterTable
ALTER TABLE "text_annotations" ADD COLUMN     "group_title" VARCHAR(120),
ADD COLUMN     "note_format_json" JSONB;

-- CreateIndex
CREATE INDEX "text_annotations_block_id_group_title_idx" ON "text_annotations"("block_id", "group_title");
