-- AlterTable
ALTER TABLE "text_annotations" ADD COLUMN     "page_number" INTEGER,
ADD COLUMN     "rects_json" JSONB,
ADD COLUMN     "selected_text" TEXT,
ALTER COLUMN "start_offset" DROP NOT NULL,
ALTER COLUMN "end_offset" DROP NOT NULL;

-- CreateTable
CREATE TABLE "concept_nodes" (
    "id" BIGSERIAL NOT NULL,
    "lesson_id" BIGINT NOT NULL,
    "label" VARCHAR(200) NOT NULL,
    "summary" TEXT,
    "source_block_id" BIGINT,
    "source_annotation_id" BIGINT,
    "source_page_number" INTEGER,
    "pos_x" DOUBLE PRECISION,
    "pos_y" DOUBLE PRECISION,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "concept_nodes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "concept_edges" (
    "id" BIGSERIAL NOT NULL,
    "lesson_id" BIGINT NOT NULL,
    "from_node_id" BIGINT NOT NULL,
    "to_node_id" BIGINT NOT NULL,
    "relation_label" VARCHAR(120),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "concept_edges_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "concept_nodes_lesson_id_idx" ON "concept_nodes"("lesson_id");

-- CreateIndex
CREATE INDEX "concept_nodes_source_annotation_id_idx" ON "concept_nodes"("source_annotation_id");

-- CreateIndex
CREATE INDEX "concept_edges_lesson_id_idx" ON "concept_edges"("lesson_id");

-- CreateIndex
CREATE INDEX "concept_edges_from_node_id_idx" ON "concept_edges"("from_node_id");

-- CreateIndex
CREATE INDEX "concept_edges_to_node_id_idx" ON "concept_edges"("to_node_id");

-- CreateIndex
CREATE INDEX "text_annotations_block_id_page_number_idx" ON "text_annotations"("block_id", "page_number");

-- AddForeignKey
ALTER TABLE "concept_nodes" ADD CONSTRAINT "concept_nodes_lesson_id_fkey" FOREIGN KEY ("lesson_id") REFERENCES "lessons"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "concept_nodes" ADD CONSTRAINT "concept_nodes_source_block_id_fkey" FOREIGN KEY ("source_block_id") REFERENCES "lesson_blocks"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "concept_nodes" ADD CONSTRAINT "concept_nodes_source_annotation_id_fkey" FOREIGN KEY ("source_annotation_id") REFERENCES "text_annotations"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "concept_edges" ADD CONSTRAINT "concept_edges_lesson_id_fkey" FOREIGN KEY ("lesson_id") REFERENCES "lessons"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "concept_edges" ADD CONSTRAINT "concept_edges_from_node_id_fkey" FOREIGN KEY ("from_node_id") REFERENCES "concept_nodes"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "concept_edges" ADD CONSTRAINT "concept_edges_to_node_id_fkey" FOREIGN KEY ("to_node_id") REFERENCES "concept_nodes"("id") ON DELETE CASCADE ON UPDATE CASCADE;
