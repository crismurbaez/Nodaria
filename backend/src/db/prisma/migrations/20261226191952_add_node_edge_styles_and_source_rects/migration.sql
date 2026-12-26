-- AlterTable
ALTER TABLE "concept_edges" ADD COLUMN     "style_json" JSONB,
ALTER COLUMN "relation_label" SET DATA TYPE VARCHAR(240);

-- AlterTable
ALTER TABLE "concept_nodes" ADD COLUMN     "source_rects_json" JSONB,
ADD COLUMN     "style_json" JSONB;
