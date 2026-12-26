# Nodaria — MVP Core (Fase 1): Base de Datos y Contratos de API

## 1. Propósito del Documento
Este documento detalla el **modelo de datos en PostgreSQL**, el **esquema de Prisma ORM** y los **contratos de la API REST** para el **MVP Core (Fase 1)** de **Nodaria** (un único usuario de estudio).

Su objetivo es que la IA de código o el desarrollador pueda implementar el **Paso 2** de `01-nodaria-mvp-spec-and-architecture.md` sin ambigüedades, manteniendo compatibilidad con futuras fases (red conceptual, notas en video, exámenes e IA).

---

## 2. Reglas de Modelado para el MVP
1. **Un solo usuario (`owner`):** se mantiene una tabla `users` mínima con una única cuenta inicial (`seed`) para guardar preferencias como `mascot_mode` y permitir escalar a múltiples usuarios más adelante sin migrar tablas.
2. **Bloques polimórficos ordenables:** `lesson_blocks` usa `position` entero (`10, 20, 30...` recomendado para facilitar reordenamientos) y `content_json` (`JSONB`). En el MVP se aceptan `rich_text`, `video_interactive` y `pdf_document` (este último almacena solo metadatos y `fileKey` de IndexedDB, nunca archivos binarios ni base64 en PostgreSQL).
3. **Texto base inmutable y coordenadas PDF normalizadas:** en bloques `rich_text`, `content_json.plainText` es la fuente de verdad sobre la cual se calculan `start_offset` y `end_offset`. En bloques `pdf_document`, las anotaciones guardan `page_number`, `rects_json` (rectángulos normalizados `0..1`) y `selected_text` opcional, dejando `start_offset` y `end_offset` en `NULL`.
4. **Prevención de errores de integridad:** usar `ON DELETE CASCADE` en lecciones, bloques, checkpoints, intentos, anotaciones y aristas, y `ON DELETE SET NULL` en `concept_nodes.source_block_id` y `concept_nodes.source_annotation_id` para que un nodo conceptual conserve su contenido aunque se elimine la anotación origen.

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
  type VARCHAR(40) NOT NULL CHECK (type IN ('rich_text', 'video_interactive', 'pdf_document')),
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

-- 6. Anotaciones sobre bloques rich_text (offsets) y pdf_document (page_number + rects_json)
CREATE TABLE text_annotations (
  id BIGSERIAL PRIMARY KEY,
  block_id BIGINT NOT NULL REFERENCES lesson_blocks(id) ON DELETE CASCADE,
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  annotation_type VARCHAR(20) NOT NULL CHECK (annotation_type IN ('highlight', 'underline', 'note')),
  color_hex VARCHAR(16) NOT NULL DEFAULT '#FEF08A',
  start_offset INTEGER CHECK (start_offset >= 0),
  end_offset INTEGER CHECK (end_offset > start_offset),
  page_number INTEGER CHECK (page_number >= 1),
  rects_json JSONB,
  selected_text TEXT,
  external_uid VARCHAR(120),
  note_text TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_annotations_block ON text_annotations(block_id, start_offset);
CREATE INDEX idx_annotations_block_page ON text_annotations(block_id, page_number);
CREATE INDEX idx_annotations_block_ext_uid ON text_annotations(block_id, external_uid);

-- 7. Nodos de red conceptual por lección
CREATE TABLE concept_nodes (
  id BIGSERIAL PRIMARY KEY,
  lesson_id BIGINT NOT NULL REFERENCES lessons(id) ON DELETE CASCADE,
  label VARCHAR(200) NOT NULL,
  summary TEXT,
  source_block_id BIGINT REFERENCES lesson_blocks(id) ON DELETE SET NULL,
  source_annotation_id BIGINT REFERENCES text_annotations(id) ON DELETE SET NULL,
  source_page_number INTEGER,
  source_pdf_fingerprint VARCHAR(120),
  pos_x DOUBLE PRECISION,
  pos_y DOUBLE PRECISION,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_concept_nodes_lesson ON concept_nodes(lesson_id);
CREATE INDEX idx_concept_nodes_annotation ON concept_nodes(source_annotation_id);
CREATE INDEX idx_concept_nodes_pdf_fp ON concept_nodes(lesson_id, source_pdf_fingerprint);

-- 8. Conexiones (aristas) entre nodos conceptuales de una lección
CREATE TABLE concept_edges (
  id BIGSERIAL PRIMARY KEY,
  lesson_id BIGINT NOT NULL REFERENCES lessons(id) ON DELETE CASCADE,
  from_node_id BIGINT NOT NULL REFERENCES concept_nodes(id) ON DELETE CASCADE,
  to_node_id BIGINT NOT NULL REFERENCES concept_nodes(id) ON DELETE CASCADE,
  relation_label VARCHAR(120),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_concept_edges_lesson ON concept_edges(lesson_id);
CREATE INDEX idx_concept_edges_from ON concept_edges(from_node_id);
CREATE INDEX idx_concept_edges_to ON concept_edges(to_node_id);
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
  conceptNodes ConceptNode[]
  conceptEdges ConceptEdge[]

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
  checkpoints  VideoCheckpoint[]
  annotations  TextAnnotation[]
  conceptNodes ConceptNode[]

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
  id             BigInt        @id @default(autoincrement())
  blockId        BigInt        @map("block_id")
  userId         BigInt        @map("user_id")
  annotationType String        @map("annotation_type") @db.VarChar(20)
  colorHex       String        @default("#FEF08A") @map("color_hex") @db.VarChar(16)
  startOffset    Int?          @map("start_offset")
  endOffset      Int?          @map("end_offset")
  pageNumber     Int?          @map("page_number")
  rectsJson      Json?         @map("rects_json")
  selectedText   String?       @map("selected_text")
  externalUid    String?       @map("external_uid") @db.VarChar(120)
  noteText       String?       @map("note_text")
  groupTitle     String?       @map("group_title") @db.VarChar(120)
  noteFormatJson Json?         @map("note_format_json")
  createdAt      DateTime      @default(now()) @map("created_at")
  updatedAt      DateTime      @updatedAt @map("updated_at")
  block          LessonBlock   @relation(fields: [blockId], references: [id], onDelete: Cascade)
  user           User          @relation(fields: [userId], references: [id], onDelete: Cascade)
  conceptNodes   ConceptNode[]

  @@index([blockId, startOffset])
  @@index([blockId, pageNumber])
  @@index([blockId, externalUid])
  @@index([blockId, groupTitle])
  @@map("text_annotations")
}

model ConceptNode {
  id                   BigInt          @id @default(autoincrement())
  lessonId             BigInt          @map("lesson_id")
  label                String          @db.VarChar(200)
  summary              String?
  sourceBlockId        BigInt?         @map("source_block_id")
  sourceAnnotationId   BigInt?         @map("source_annotation_id")
  sourcePageNumber     Int?            @map("source_page_number")
  sourcePdfFingerprint String?         @map("source_pdf_fingerprint") @db.VarChar(120)
  sourceRectsJson      Json?           @map("source_rects_json")
  styleJson            Json?           @map("style_json")
  posX                 Float?          @map("pos_x")
  posY                 Float?          @map("pos_y")
  createdAt            DateTime        @default(now()) @map("created_at")
  updatedAt            DateTime        @updatedAt @map("updated_at")
  lesson               Lesson          @relation(fields: [lessonId], references: [id], onDelete: Cascade)
  sourceBlock          LessonBlock?    @relation(fields: [sourceBlockId], references: [id], onDelete: SetNull)
  sourceAnnotation     TextAnnotation? @relation(fields: [sourceAnnotationId], references: [id], onDelete: SetNull)
  outgoingEdges        ConceptEdge[]   @relation("ConceptEdgeFrom")
  incomingEdges        ConceptEdge[]   @relation("ConceptEdgeTo")

  @@index([lessonId])
  @@index([sourceAnnotationId])
  @@index([lessonId, sourcePdfFingerprint])
  @@map("concept_nodes")
}

model ConceptEdge {
  id            BigInt      @id @default(autoincrement())
  lessonId      BigInt      @map("lesson_id")
  fromNodeId    BigInt      @map("from_node_id")
  toNodeId      BigInt      @map("to_node_id")
  relationLabel String?     @map("relation_label") @db.VarChar(240)
  styleJson     Json?       @map("style_json")
  createdAt     DateTime    @default(now()) @map("created_at")
  lesson        Lesson      @relation(fields: [lessonId], references: [id], onDelete: Cascade)
  fromNode      ConceptNode @relation("ConceptEdgeFrom", fields: [fromNodeId], references: [id], onDelete: Cascade)
  toNode        ConceptNode @relation("ConceptEdgeTo", fields: [toNodeId], references: [id], onDelete: Cascade)

  @@index([lessonId])
  @@index([fromNodeId])
  @@index([toNodeId])
  @@map("concept_edges")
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

### 5.3 Bloque `pdf_document`
> **Regla:** nunca guardar datos binarios ni `data:application/pdf;base64,...` en `fileKey`. El binario vive en disco (vía File System Access API en Chrome/Edge) o en **IndexedDB** (Firefox/Safari). `pdfFingerprint` es la huella interna estable del documento PDF (no cambia aunque otro programa modifique el peso del archivo) y permite reconectar automáticamente nodos huérfanos si se vuelve a agregar el libro.
```json
{
  "title": "Capítulo 1: Búsqueda Binaria",
  "fileName": "Grokking_Algorithms_2nd_Ed.pdf",
  "fileKey": "pdf://d41d8cd98f00b204e9800998ecf8427e",
  "pdfFingerprint": "d41d8cd98f00b204e9800998ecf8427e",
  "totalPages": 322,
  "lastPage": 49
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

### 6.5 Anotaciones (`text_annotations` — `rich_text` y `pdf_document`)
| Método | Ruta | Descripción |
| :--- | :--- | :--- |
| `GET` | `/api/blocks/:blockId/annotations` | Lista anotaciones del bloque (acepta filtro opcional `?pageNumber=` para `pdf_document`). |
| `POST` | `/api/blocks/:blockId/annotations` | Crea un resaltado, subrayado o nota. Exige `startOffset`/`endOffset` en `rich_text` o `pageNumber`/`rectsJson` (y guarda `selectedText`, `groupTitle` y `noteFormatJson` opcionales) en `pdf_document`. |
| `PATCH` | `/api/annotations/:annotationId` | Edita `noteText`, `colorHex`, `annotationType`, `groupTitle`, `noteFormatJson` (y `pageNumber`/`rectsJson`/`selectedText` en `pdf_document`). |
| `DELETE` | `/api/annotations/:annotationId` | Elimina la anotación (los nodos conceptuales vinculados quedan con `sourceAnnotationId = null`). |

**Ejemplo `POST /api/blocks/:blockId/annotations` (`rich_text`):**
```json
{
  "annotationType": "note",
  "colorHex": "#FEF08A",
  "startOffset": 4,
  "endOffset": 23,
  "noteText": "Concepto clave para repasar antes de pasar al siguiente capítulo."
}
```

**Ejemplo `POST /api/blocks/:blockId/annotations` (`pdf_document`):**
```json
{
  "annotationType": "note",
  "colorHex": "#FEF08A",
  "pageNumber": 49,
  "rectsJson": [
    { "x": 0.12, "y": 0.34, "width": 0.48, "height": 0.025 }
  ],
  "selectedText": "Binary search runs in O(log n) time.",
  "noteText": "Comparar con búsqueda lineal O(n)."
}
```

### 6.6 Red Conceptual (`concept_nodes` & `concept_edges`)
| Método | Ruta | Descripción |
| :--- | :--- | :--- |
| `GET` | `/api/lessons/:lessonId/graph` | Devuelve `{ "nodes": [...], "edges": [...] }` de la lección con IDs en `string`. |
| `POST` | `/api/lessons/:lessonId/nodes` | Crea un nodo (`label`, `summary?`, `sourceBlockId?`, `sourceAnnotationId?`, `sourcePageNumber?`, `sourceRectsJson?`, `styleJson?`, `posX?`, `posY?`). Si se envía `sourceAnnotationId`, completa automáticamente `sourceBlockId`, `sourcePageNumber` y `sourceRectsJson`. |
| `PATCH` | `/api/nodes/:nodeId` | Actualiza `label`, `summary`, `posX`, `posY`, `sourcePageNumber`, `sourceAnnotationId`, `sourceRectsJson` o `styleJson` (color, forma, formato de texto). |
| `DELETE` | `/api/nodes/:nodeId` | Elimina el nodo y sus aristas conectadas en cascada. |
| `POST` | `/api/lessons/:lessonId/edges` | Crea una conexión entre `fromNodeId` y `toNodeId` con `relationLabel` y `styleJson` opcionales. |
| `PATCH` | `/api/edges/:edgeId` | Actualiza `relationLabel`, `styleJson` (curva/recta/codo, línea llena/guiones/punteada, puntas, color, desplazamiento de curva y etiqueta) y/o reasigna `fromNodeId`/`toNodeId`. |
| `DELETE` | `/api/edges/:edgeId` | Elimina la conexión. |

---

## 7. Validaciones y Errores Comunes (HTTP Status Codes)
- **`400 Bad Request`:** `timestampSec < 0`, `endOffset <= startOffset`, `type` inválido, `correctOptionIndex` fuera de rango en `multiple_choice`, `fileKey` con base64/`data:`, `lastPage > totalPages`, `rectsJson` fuera de `[0, 1]`, auto-lazo (`fromNodeId === toNodeId`), nodo/anotación de otra lección, o intento de crear un *checkpoint* sobre un bloque no `video_interactive` (o anotación sobre `video_interactive`).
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