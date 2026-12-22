# Nodaria — MVP Core (Fase 1): Base de Datos y Contratos de API

## 1. Propósito del Documento
Este documento detalla el **modelo de datos en PostgreSQL**, el **esquema de Prisma ORM** y los **contratos de la API REST** para el **MVP Core (Fase 1)** de **Nodaria** (un único usuario de estudio).

Su objetivo es que la IA de código o el desarrollador pueda implementar el **Paso 2** de `01-nodaria-mvp-spec-and-architecture.md` sin ambigüedades, manteniendo compatibilidad con futuras fases (red conceptual, notas en video, exámenes e IA).

---

## 2. Reglas de Modelado para el MVP
1. **Un solo usuario (`owner`):** se mantiene una tabla `users` mínima con una única cuenta inicial (`seed`) para guardar preferencias como `mascot_mode` y permitir escalar a múltiples usuarios más adelante sin migrar tablas.
2. **Bloques polimórficos ordenables:** `lesson_blocks` usa `position` entero (`10, 20, 30...` recomendado para facilitar reordenamientos) y `content_json` (`JSONB`). En el MVP solo se aceptan `rich_text` y `video_interactive`.
3. **Texto base inmutable para anotaciones:** en bloques `rich_text`, `content_json.plainText` es la fuente de verdad sobre la cual se calculan `start_offset` y `end_offset`. Nunca se inyecta HTML de marcas dentro del texto base guardado.
4. **Prevención de errores de integridad:** usar `ON DELETE CASCADE` para que al borrar una lección o un bloque se limpien sus *checkpoints*, intentos y anotaciones asociadas.

---

## 3. Esquema SQL (PostgreSQL)

```sql
-- 1. Usuario de estudio (1 fila en el MVP)
CREATE TABLE users (
  id BIGSERIAL PRIMARY KEY,
  full_name VARCHAR(150) NOT NULL,
  email VARCHAR(180) UNIQUE NOT NULL,
  mascot_mode VARCHAR(16) NOT NULL DEFAULT 'active' CHECK (mascot_mode IN ('active', 'muted', 'hidden')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 2. Lecciones o capítulos (agrupables por libro mediante book_title)
CREATE TABLE lessons (
  id BIGSERIAL PRIMARY KEY,
  owner_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  book_title VARCHAR(200),
  chapter_order INTEGER,
  title VARCHAR(200) NOT NULL,
  slug VARCHAR(220) UNIQUE NOT NULL,
  description TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_lessons_owner ON lessons(owner_id, updated_at DESC);

-- 3. Bloques ordenados dentro de una lección
CREATE TABLE lesson_blocks (
  id BIGSERIAL PRIMARY KEY,
  lesson_id BIGINT NOT NULL REFERENCES lessons(id) ON DELETE CASCADE,
  position INTEGER NOT NULL,
  type VARCHAR(40) NOT NULL CHECK (type IN ('rich_text', 'video_interactive')),
  content_json JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (lesson_id, position)
);

CREATE INDEX idx_lesson_blocks_lesson ON lesson_blocks(lesson_id, position);

-- 4. Pausas interactivas (checkpoints) en bloques video_interactive
CREATE TABLE video_checkpoints (
  id BIGSERIAL PRIMARY KEY,
  block_id BIGINT NOT NULL REFERENCES lesson_blocks(id) ON DELETE CASCADE,
  timestamp_sec INTEGER NOT NULL CHECK (timestamp_sec >= 0),
  question_type VARCHAR(30) NOT NULL CHECK (question_type IN ('multiple_choice', 'text_input')),
  prompt TEXT NOT NULL,
  options_json JSONB,            -- Array de strings para multiple_choice
  correct_option_index INTEGER,  -- Índice 0-based para multiple_choice
  reference_answer TEXT,         -- Respuesta orientativa opcional para text_input
  explanation TEXT,              -- Explicación breve que se muestra al responder
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_checkpoints_block ON video_checkpoints(block_id, timestamp_sec);

-- 5. Intentos/respuestas en pausas de video
CREATE TABLE checkpoint_attempts (
  id BIGSERIAL PRIMARY KEY,
  checkpoint_id BIGINT NOT NULL REFERENCES video_checkpoints(id) ON DELETE CASCADE,
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  answer_text TEXT,
  selected_option_index INTEGER,
  is_correct BOOLEAN, -- NULL para text_input sin evaluación automática
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 6. Anotaciones sobre bloques rich_text (resaltar, subrayar, notas)
CREATE TABLE text_annotations (
  id BIGSERIAL PRIMARY KEY,
  block_id BIGINT NOT NULL REFERENCES lesson_blocks(id) ON DELETE CASCADE,
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  annotation_type VARCHAR(20) NOT NULL CHECK (annotation_type IN ('highlight', 'underline', 'note')),
  color_hex VARCHAR(16) NOT NULL DEFAULT '#FEF08A',
  start_offset INTEGER NOT NULL CHECK (start_offset >= 0),
  end_offset INTEGER NOT NULL CHECK (end_offset > start_offset),
  note_text TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_annotations_block ON text_annotations(block_id, start_offset);
```

---

## 4. Esquema Equivalente en Prisma (`backend/src/db/prisma/schema.prisma`)

```prisma
generator client {
  provider = "prisma-client-js"
}

datasource db {
  provider = "postgresql"
  url      = env("DATABASE_URL")
}

model User {
  id           BigInt              @id @default(autoincrement())
  fullName     String              @map("full_name") @db.VarChar(150)
  email        String              @unique @db.VarChar(180)
  mascotMode   String              @default("active") @map("mascot_mode") @db.VarChar(16)
  createdAt    DateTime            @default(now()) @map("created_at")
  updatedAt    DateTime            @updatedAt @map("updated_at")
  lessons      Lesson[]
  attempts     CheckpointAttempt[]
  annotations  TextAnnotation[]

  @@map("users")
}

model Lesson {
  id           BigInt        @id @default(autoincrement())
  ownerId      BigInt        @map("owner_id")
  bookTitle    String?       @map("book_title") @db.VarChar(200)
  chapterOrder Int?          @map("chapter_order")
  title        String        @db.VarChar(200)
  slug         String        @unique @db.VarChar(220)
  description  String?
  createdAt    DateTime      @default(now()) @map("created_at")
  updatedAt    DateTime      @updatedAt @map("updated_at")
  owner        User          @relation(fields: [ownerId], references: [id], onDelete: Cascade)
  blocks       LessonBlock[]

  @@index([ownerId, updatedAt(sort: Desc)])
  @@map("lessons")
}

model LessonBlock {
  id          BigInt            @id @default(autoincrement())
  lessonId    BigInt            @map("lesson_id")
  position    Int
  type        String            @db.VarChar(40)
  contentJson Json              @map("content_json")
  createdAt   DateTime          @default(now()) @map("created_at")
  updatedAt   DateTime          @updatedAt @map("updated_at")
  lesson      Lesson            @relation(fields: [lessonId], references: [id], onDelete: Cascade)
  checkpoints VideoCheckpoint[]
  annotations TextAnnotation[]

  @@unique([lessonId, position])
  @@index([lessonId, position])
  @@map("lesson_blocks")
}

model VideoCheckpoint {
  id                 BigInt              @id @default(autoincrement())
  blockId            BigInt              @map("block_id")
  timestampSec       Int                 @map("timestamp_sec")
  questionType       String              @map("question_type") @db.VarChar(30)
  prompt             String
  optionsJson        Json?               @map("options_json")
  correctOptionIndex Int?                @map("correct_option_index")
  referenceAnswer    String?             @map("reference_answer")
  explanation        String?
  createdAt          DateTime            @default(now()) @map("created_at")
  block              LessonBlock         @relation(fields: [blockId], references: [id], onDelete: Cascade)
  attempts           CheckpointAttempt[]

  @@index([blockId, timestampSec])
  @@map("video_checkpoints")
}

model CheckpointAttempt {
  id                  BigInt          @id @default(autoincrement())
  checkpointId        BigInt          @map("checkpoint_id")
  userId              BigInt          @map("user_id")
  answerText          String?         @map("answer_text")
  selectedOptionIndex Int?            @map("selected_option_index")
  isCorrect           Boolean?        @map("is_correct")
  createdAt           DateTime        @default(now()) @map("created_at")
  checkpoint          VideoCheckpoint @relation(fields: [checkpointId], references: [id], onDelete: Cascade)
  user                User            @relation(fields: [userId], references: [id], onDelete: Cascade)

  @@map("checkpoint_attempts")
}

model TextAnnotation {
  id             BigInt      @id @default(autoincrement())
  blockId        BigInt      @map("block_id")
  userId         BigInt      @map("user_id")
  annotationType String      @map("annotation_type") @db.VarChar(20)
  colorHex       String      @default("#FEF08A") @map("color_hex") @db.VarChar(16)
  startOffset    Int         @map("start_offset")
  endOffset      Int         @map("end_offset")
  noteText       String?     @map("note_text")
  createdAt      DateTime    @default(now()) @map("created_at")
  updatedAt      DateTime    @updatedAt @map("updated_at")
  block          LessonBlock @relation(fields: [blockId], references: [id], onDelete: Cascade)
  user           User        @relation(fields: [userId], references: [id], onDelete: Cascade)

  @@index([blockId, startOffset])
  @@map("text_annotations")
}
```

---

## 5. Formatos de `content_json` según Tipo de Bloque

### 5.1 Bloque `rich_text`
```json
{
  "title": "Introducción al concepto",
  "plainText": "Una estructura de datos organiza la información para acceder y modificarla de forma eficiente."
}
```

### 5.2 Bloque `video_interactive`
```json
{
  "title": "Explicación en video",
  "youtubeUrl": "https://www.youtube.com/watch?v=SxD2ME4IFeQ",
  "youtubeVideoId": "SxD2ME4IFeQ"
}
```

---

## 6. Contratos de la API REST (Base URL: `/api`)

> **Nota sobre IDs:** si usás `BIGSERIAL` / `BigInt` en PostgreSQL + Prisma, serializá los IDs como **string** en las respuestas JSON para evitar problemas de precisión en JavaScript.

### 6.1 Salud y Preferencias del Usuario
| Método | Ruta | Descripción |
| :--- | :--- | :--- |
| `GET` | `/api/health` | Verifica estado del servidor y conexión a PostgreSQL (`{ "status": "ok" }`). |
| `GET` | `/api/preferences` | Devuelve las preferencias del usuario único (`{ "mascotMode": "active" }`). |
| `PATCH` | `/api/preferences` | Actualiza `mascotMode` (`"active" | "muted" | "hidden"`). |

### 6.2 Lecciones (`lessons`)
| Método | Ruta | Descripción |
| :--- | :--- | :--- |
| `GET` | `/api/lessons` | Lista todas las lecciones ordenadas por `updatedAt` descendente. |
| `POST` | `/api/lessons` | Crea una lección (`title`, `description?`, `bookTitle?`, `chapterOrder?`). Genera `slug` único. |
| `GET` | `/api/lessons/:idOrSlug` | Devuelve la lección completa con `blocks[]` ordenados por `position`, incluyendo `checkpoints[]` y `annotations[]` por bloque. |
| `PATCH` | `/api/lessons/:id` | Edita `title`, `description`, `bookTitle` o `chapterOrder`. |
| `DELETE` | `/api/lessons/:id` | Elimina la lección y todo su contenido en cascada. |

### 6.3 Bloques (`lesson_blocks`)
| Método | Ruta | Descripción |
| :--- | :--- | :--- |
| `POST` | `/api/lessons/:lessonId/blocks` | Agrega un bloque (`type`, `contentJson`, `position?`). |
| `PATCH` | `/api/blocks/:blockId` | Actualiza `contentJson` o `position` de un bloque. |
| `PATCH` | `/api/lessons/:lessonId/blocks/reorder` | Recibe `{ "orderedBlockIds": ["3", "1", "2"] }` y actualiza posiciones dentro de una transacción. |
| `DELETE` | `/api/blocks/:blockId` | Elimina un bloque y sus hijos en cascada. |

### 6.4 Pausas de Video (`video_checkpoints` & `attempts`)
| Método | Ruta | Descripción |
| :--- | :--- | :--- |
| `POST` | `/api/blocks/:blockId/checkpoints` | Crea un *checkpoint* en un bloque `video_interactive`. |
| `GET` | `/api/blocks/:blockId/checkpoints` | Lista los *checkpoints* de un bloque ordenados por `timestampSec`. |
| `PATCH` | `/api/checkpoints/:checkpointId` | Edita pregunta, segundo, opciones o explicación. |
| `DELETE` | `/api/checkpoints/:checkpointId` | Elimina un *checkpoint*. |
| `POST` | `/api/checkpoints/:checkpointId/attempt` | Registra respuesta (`selectedOptionIndex` o `answerText`), calcula `isCorrect` si es `multiple_choice` y devuelve feedback + `explanation`. |

**Ejemplo `POST /api/blocks/:blockId/checkpoints` (`multiple_choice`):**
```json
{
  "timestampSec": 45,
  "questionType": "multiple_choice",
  "prompt": "¿Cuál es la ventaja principal de un índice en PostgreSQL?",
  "options": ["Reduce el tamaño del disco", "Acelera las búsquedas de lectura", "Elimina la necesidad de claves primarias"],
  "correctOptionIndex": 1,
  "explanation": "Los índices evitan escanear toda la tabla en consultas frecuentes."
}
```

**Ejemplo de respuesta `POST /api/checkpoints/:checkpointId/attempt`:**
```json
{
  "attemptId": "12",
  "isCorrect": true,
  "correctOptionIndex": 1,
  "explanation": "Los índices evitan escanear toda la tabla en consultas frecuentes."
}
```

### 6.5 Anotaciones de Texto (`text_annotations`)
| Método | Ruta | Descripción |
| :--- | :--- | :--- |
| `GET` | `/api/blocks/:blockId/annotations` | Lista anotaciones del bloque ordenadas por `startOffset`. |
| `POST` | `/api/blocks/:blockId/annotations` | Crea un resaltado, subrayado o nota. |
| `PATCH` | `/api/annotations/:annotationId` | Edita `noteText`, `colorHex` o `annotationType`. |
| `DELETE` | `/api/annotations/:annotationId` | Elimina la anotación. |

**Ejemplo `POST /api/blocks/:blockId/annotations`:**
```json
{
  "annotationType": "note",
  "colorHex": "#FEF08A",
  "startOffset": 4,
  "endOffset": 23,
  "noteText": "Concepto clave para repasar antes de pasar al siguiente capítulo."
}
```

---

## 7. Validaciones y Errores Comunes (HTTP Status Codes)
- **`400 Bad Request`:** `timestampSec < 0`, `endOffset <= startOffset`, `type` inválido, `correctOptionIndex` fuera de rango en `multiple_choice`, o intento de crear un *checkpoint* sobre un bloque `rich_text` (y viceversa para anotaciones).
- **`404 Not Found`:** `lessonId`, `blockId`, `checkpointId` o `annotationId` inexistente.
- **`409 Conflict`:** choque de `slug` o `position` duplicada (al reordenar, usar transacción con posiciones temporales negativas o incrementar de a 10).

---

## 8. Guía de Prueba Rápida del Paso 2 (Backend)
1. Ejecutá la migración inicial de PostgreSQL/Prisma y un `seed` que cree el usuario único (por ejemplo `id = 1`, `mascotMode = 'active'`).
2. Probá `GET /api/health` y verificá `{ "status": "ok" }`.
3. Creá una lección con `POST /api/lessons`.
4. Agregá un bloque `rich_text` y un bloque `video_interactive`.
5. Creá un *checkpoint* `multiple_choice` en el bloque de video y enviá un intento con `POST /api/checkpoints/:id/attempt`.
6. Creá una anotación `highlight` y una `note` en el bloque `rich_text`.
7. Ejecutá `GET /api/lessons/:id` y verificá que devuelva la lección completa con ambos bloques ordenados, sus *checkpoints* y sus anotaciones.