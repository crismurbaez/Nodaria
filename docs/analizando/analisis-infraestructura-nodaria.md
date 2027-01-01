# Análisis de Infraestructura Actual y Futura de Nodaria

**Fecha de análisis:** 2026-12-31  
**Repositorio:** `Nodaria` (`frontend/` + `backend/` + `docs/`)

---

## 1. Resumen Ejecutivo

Nodaria cuenta hoy con una **arquitectura híbrida "Local-First" (Escenario C — Opción 5 Freemium)** que separa claramente el **Frontend** del **Backend**:

- **Lo que se está utilizando HOY en producción (Vercel — costo $0/mes):**
  - El **Frontend (Angular 18 + PWA)** corre **100 % en el navegador del usuario** (`environment.prod.ts` tiene `apiUrl: ''` y `defaultStorageMode: 'local_only'`).
  - Los datos (lecciones, bloques, anotaciones, dibujos, marcadores, nodos, conexiones y preferencias) se guardan en **IndexedDB** del navegador, los archivos PDF/videos locales se leen desde el equipo mediante **File System Access API / IndexedDB**, y la sincronización entre dispositivos usa **Google Drive del propio usuario** directamente desde el navegador (OAuth `drive.file`, sin pasar por ningún servidor propio).
- **Lo que YA está construido en el Backend (usado hoy solo en desarrollo local):**
  - Una API REST completa en **Node.js + TypeScript + Express + Prisma ORM + PostgreSQL 16** con **8 modelos de datos** y **8 módulos de endpoints** (`/api/health`, `/api/preferences`, `/api/lessons`, `/api/blocks`, `/api/annotations`, `/api/checkpoints`, `/api/graph`, `/api/youtube`).
  - Hoy funciona en tu PC (`http://localhost:3000/api`) cuando eliges el modo `Conectado con caché local`, pero **todavía no está desplegado en un servidor remoto** porque la etapa actual es gratuita ($0) y de pruebas personales.
- **Lo que FALTA implementar:**
  - En **Frontend (MVP):** anotador interactivo sobre bloques `+ Texto` (`rich_text`), diálogo de impresión personalizable y batería de pruebas automatizadas (unitarias/E2E).
  - En **Backend + Nube (Fase 3 — Nodaria Plus):** autenticación multiusuario real (aislamiento por `userId`), almacenamiento de archivos en **Cloudflare R2** con URLs firmadas y cuotas, pasarela de pagos (suscripción mensual/anual + paquetes prepagos), asistente de migración Free ↔ Plus, despliegue del backend + PostgreSQL gestionado, e historial/compartir lecciones para Plus.

---

## 2. Diagrama General de Infraestructura (Frontend vs. Backend)

![Diagrama de Infraestructura de Nodaria — Frontend, Servicios Externos y Backend](./infraestructura-nodaria.svg)

> **Nota visual:** Verde = **Activo hoy en producción (Vercel · $0/mes)** · Ámbar = **Construido y operativo en local (pendiente de deploy)** · Violeta punteado = **Pendiente por implementar (cierre MVP / Nodaria Plus)**.

---

## 3. Desglose Detallado: Frontend vs. Backend

### A. Lado Frontend (`frontend/` — Angular 18 Standalone + Vanilla CSS)

| Capa / Módulo | Estado | ¿Se usa hoy en producción? | Detalle técnico |
|---|---|---|---|
| **Hosting SPA (`vercel.json`)** | Implementado | **Sí (Vercel)** | Sitio estático Angular servido con HTTPS, sin servidor backend requerido. |
| **PWA y Offline (`sw.js`, `manifest.webmanifest`, `PwaInstallService`)** | Implementado | **Sí** | Instalable en PC/móvil; caché segura de app shell y activos. |
| **Visor PDF + Dibujo + Goma + Interoperabilidad (`PdfViewerComponent`, `pdfjs-dist`, `pdf-lib`, `qpdf-wasm`)** | Implementado | **Sí** | 1/2 páginas, zoom editable, búsqueda, marcadores ISO 32000, resaltados/subrayados multicolor, notas, textos libres, dibujos/figuras editables, goma, reparación de PDFs y barra fija contextual. |
| **Mapa de Conceptos (`ConceptGraphComponent`)** | Implementado | **Sí** | Lienzo SVG infinito, nodos/aristas personalizables, curvatura separada de etiqueta, selección por recuadro, deshacer desplegable y saltos bidireccionales. |
| **Video Interactivo (`YoutubePlayerComponent`, `CheckpointModalComponent`)** | Implementado | **Sí** | YouTube IFrame API, videos locales (File System Access) y Google Drive (interactivo / simple), pausas cada 250 ms, capítulos, notas/textos libres temporizados y relaciones cruzadas. |
| **Multimonitor + Mascota (`WindowSyncService`, `MascotWidgetComponent`)** | Implementado | **Sí** | Secciones desacoplables (`BroadcastChannel`), sincronización en vivo y vuelo direccional de la mascota Nodaria entre ventanas y ventanas emergentes. |
| **Motor de Almacenamiento Local-First (`HybridStorageRepository`, `LocalNodariaDbService`, `PdfStorageService`, `VideoStorageService`)** | Implementado | **Sí** | IndexedDB + File System Access API + respaldo `.nodaria.json` + cola offline. |
| **Sincronización Nube Personal (`GoogleDriveSyncService`)** | Implementado | **Sí (opcional)** | OAuth directo desde el navegador (`drive.file`), sync por lección + `tombstones.json` + subida reanudable de PDFs. |
| **Anotador sobre bloques `+ Texto` (`rich_text`)** | **Pendiente** | No | Hoy los bloques `rich_text` se crean y muestran, pero aún falta la selección/resaltado/subrayado/notas por *offsets* sobre texto enriquecido. |
| **Modal de Impresión Personalizable (`@media print`)** | **Parcial** | Parcial | Existen estilos `@media print`, pero falta el modal previo para elegir *con/sin resaltados, con/sin notas, con/sin mapa*. |
| **UI de Cuenta, Planes y Pagos Plus** | **Pendiente** | No | Pantallas de inicio de sesión multiusuario, medidor de cuota de nube, checkout Plus y asistente de migración Free ↔ Plus. |
| **Pruebas Automatizadas (Unitarias / E2E)** | **Pendiente** | No | Solo existe `app.component.spec.ts` base; faltan specs de servicios críticos y suite E2E. |

---

### B. Lado Backend (`backend/` — Node.js + TypeScript + Express + Prisma + PostgreSQL 16)

| Módulo / Componente | Estado | ¿Se usa hoy en producción? | Detalle técnico |
|---|---|---|---|
| **Servidor Express + Configuración (`main.ts`, `app.ts`, `env.ts`)** | Implementado | **No (solo local)** | CORS configurable, JSON hasta `10mb`, manejo centralizado de errores HTTP (`400`/`404`/`409`). |
| **Base de Datos PostgreSQL 16 + Prisma (`schema.prisma`, 5 migraciones)** | Implementado | **No (solo local)** | 8 tablas relacionales con `ON DELETE CASCADE` e IDs `BigInt` serializados como `string`: `users`, `lessons`, `lesson_blocks`, `video_checkpoints`, `checkpoint_attempts`, `text_annotations`, `concept_nodes`, `concept_edges`. |
| **Módulos REST (`/api/*`)** | Implementado | **No (solo local)** | `health`, `preferences`, `lessons`, `blocks` (incl. `pdf_document` y reorden), `annotations` (incl. dibujos/notas/PDF), `checkpoints` (y attempts), `graph` (nodos/aristas) y `youtube` (extracción de capítulos/subtítulos). |
| **Usuario único (`owner.ts`, `seed.ts`)** | Implementado | **No (solo local)** | Hoy opera en modo monousuario fijo para pruebas locales. |
| **Autenticación Multiusuario (Email/Pass + Google OAuth + JWT/Sessions)** | **Pendiente** | No | Necesario antes de abrir el backend a múltiples personas en la nube. |
| **Almacenamiento en Nube Plus (Cloudflare R2 + Presigned URLs + Cuotas)** | **Pendiente** | No | Subida/descarga directa a R2 sin pasar binarios por Express y control estricto de `storageUsedBytes` / `storageQuotaBytes`. |
| **Suscripciones, Paquetes Prepagos y Webhooks de Pago** | **Pendiente** | No | Integración con pasarela global (Lemon Squeezy / Paddle) y regional (Mercado Pago), manejo de renovaciones y período de gracia de 30 días. |
| **Despliegue Productivo del Backend + BD Gestionada** | **Pendiente** | No | Configurar hosting de API (ej. Render / Railway / Fly.io) + PostgreSQL gestionado (ej. Neon / Supabase) + variables de entorno y monitoreo. |

---

## 4. Nota Importante sobre YouTube en Producción Hoy

Hoy en producción (`environment.prod.ts` tiene `apiUrl: ''`), todo el frontend funciona a $0 sin backend. El único detalle que depende opcionalmente del backend es el módulo `/api/youtube` (que ayuda a leer subtítulos/capítulos de YouTube sorteando restricciones CORS del navegador). Si en algún momento necesitas esa extracción automática en la versión pública gratuita, se puede desplegar únicamente una función serverless liviana en Vercel (`/api/youtube`) manteniendo el costo mensual en cero sin levantar todavía toda la base de datos.

---

## 5. Orden Recomendado para lo que Falta Implementar

1. **Corto plazo (Etapa Gratuita — Pruebas con familiares, amigos y lanzamiento público $0):**
   - Completar el **anotador interactivo de bloques `+ Texto` (`rich_text`)**.
   - Agregar el **modal de impresión personalizable** (con/sin marcas, notas y mapa).
   - Agregar **pruebas automatizadas clave** (especialmente interoperabilidad PDF, sincronización Drive y reproductor de video) y pulido final de estabilidad.
   - *(Opcional sin costo)* Publicar una función serverless mínima en Vercel para `/api/youtube` si quieres subtítulos/capítulos automáticos sin backend fijo.
2. **Mediano plazo (Fase 3 — Lanzamiento de Nodaria Plus Rentable):**
   - Desplegar **Backend Express + PostgreSQL gestionado** con **Autenticación Multiusuario** y aislamiento por `userId`.
   - Integrar **Cloudflare R2** (URLs firmadas + control de cuotas).
   - Integrar **Pasarela de Pagos** (suscripción mensual/anual + paquetes prepagos) + **Asistente de migración Free ↔ Plus**.
   - Agregar **funciones exclusivas Plus** (historial de versiones, compartir lecciones por enlace y herramientas opcionales de estudio asistido).
