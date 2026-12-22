-- CreateTable
CREATE TABLE "users" (
    "id" BIGSERIAL NOT NULL,
    "full_name" VARCHAR(150) NOT NULL,
    "email" VARCHAR(180) NOT NULL,
    "mascot_mode" VARCHAR(16) NOT NULL DEFAULT 'active',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "users_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "lessons" (
    "id" BIGSERIAL NOT NULL,
    "owner_id" BIGINT NOT NULL,
    "book_title" VARCHAR(200),
    "chapter_order" INTEGER,
    "title" VARCHAR(200) NOT NULL,
    "slug" VARCHAR(220) NOT NULL,
    "description" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "lessons_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "lesson_blocks" (
    "id" BIGSERIAL NOT NULL,
    "lesson_id" BIGINT NOT NULL,
    "position" INTEGER NOT NULL,
    "type" VARCHAR(40) NOT NULL,
    "content_json" JSONB NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "lesson_blocks_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "video_checkpoints" (
    "id" BIGSERIAL NOT NULL,
    "block_id" BIGINT NOT NULL,
    "timestamp_sec" INTEGER NOT NULL,
    "question_type" VARCHAR(30) NOT NULL,
    "prompt" TEXT NOT NULL,
    "options_json" JSONB,
    "correct_option_index" INTEGER,
    "reference_answer" TEXT,
    "explanation" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "video_checkpoints_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "checkpoint_attempts" (
    "id" BIGSERIAL NOT NULL,
    "checkpoint_id" BIGINT NOT NULL,
    "user_id" BIGINT NOT NULL,
    "answer_text" TEXT,
    "selected_option_index" INTEGER,
    "is_correct" BOOLEAN,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "checkpoint_attempts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "text_annotations" (
    "id" BIGSERIAL NOT NULL,
    "block_id" BIGINT NOT NULL,
    "user_id" BIGINT NOT NULL,
    "annotation_type" VARCHAR(20) NOT NULL,
    "color_hex" VARCHAR(16) NOT NULL DEFAULT '#FEF08A',
    "start_offset" INTEGER NOT NULL,
    "end_offset" INTEGER NOT NULL,
    "note_text" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "text_annotations_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "users_email_key" ON "users"("email");

-- CreateIndex
CREATE UNIQUE INDEX "lessons_slug_key" ON "lessons"("slug");

-- CreateIndex
CREATE INDEX "lessons_owner_id_updated_at_idx" ON "lessons"("owner_id", "updated_at" DESC);

-- CreateIndex
CREATE INDEX "lesson_blocks_lesson_id_position_idx" ON "lesson_blocks"("lesson_id", "position");

-- CreateIndex
CREATE UNIQUE INDEX "lesson_blocks_lesson_id_position_key" ON "lesson_blocks"("lesson_id", "position");

-- CreateIndex
CREATE INDEX "video_checkpoints_block_id_timestamp_sec_idx" ON "video_checkpoints"("block_id", "timestamp_sec");

-- CreateIndex
CREATE INDEX "text_annotations_block_id_start_offset_idx" ON "text_annotations"("block_id", "start_offset");

-- AddForeignKey
ALTER TABLE "lessons" ADD CONSTRAINT "lessons_owner_id_fkey" FOREIGN KEY ("owner_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "lesson_blocks" ADD CONSTRAINT "lesson_blocks_lesson_id_fkey" FOREIGN KEY ("lesson_id") REFERENCES "lessons"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "video_checkpoints" ADD CONSTRAINT "video_checkpoints_block_id_fkey" FOREIGN KEY ("block_id") REFERENCES "lesson_blocks"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "checkpoint_attempts" ADD CONSTRAINT "checkpoint_attempts_checkpoint_id_fkey" FOREIGN KEY ("checkpoint_id") REFERENCES "video_checkpoints"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "checkpoint_attempts" ADD CONSTRAINT "checkpoint_attempts_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "text_annotations" ADD CONSTRAINT "text_annotations_block_id_fkey" FOREIGN KEY ("block_id") REFERENCES "lesson_blocks"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "text_annotations" ADD CONSTRAINT "text_annotations_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
