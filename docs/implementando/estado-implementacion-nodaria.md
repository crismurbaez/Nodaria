# Estado de Implementación de Nodaria

Este documento registra **todo lo que ya está implementado (con fecha)** y **todo lo que falta por implementar**, incluyendo el plan por fases del **Escenario C — Opción 5 (Freemium: Gratis $0 Local/Drive + Nodaria Plus Rentable)**.

> **Etapa actual de lanzamiento:** Pruebas personales gratuitas → Pruebas con familiares y amigos → Lanzamiento público gratuito → Lanzamiento de **Nodaria Plus** (suscripción mensual/anual o paquetes prepagos cubriendo costos reales + margen de ganancia).

---

## 1. Funcionalidades Ya Implementadas (Historial con Fechas)

### Base del proyecto y Backend (Pasos 1 y 2 + Migración Incremental)
- [x] **2026-12-20** · Estructura base del repositorio (`frontend/` Angular 18 standalone + vanilla CSS, `backend/` Node.js + TypeScript + Express + Prisma, `docs/`), `.gitignore`, entornos y endpoint de salud `GET /api/health` verificado contra PostgreSQL 16.
- [x] **2026-12-20** · Esquema completo de base de datos (`users`, `lessons`, `lesson_blocks`, `video_checkpoints`, `checkpoint_attempts`, `text_annotations`) con seed idempotente, IDs serializados como `string` y `ON DELETE CASCADE`.
- [x] **2026-12-20** · Endpoints REST completos bajo `/api` (preferencias, lecciones, bloques, reordenamiento, pausas/intentos de video y anotaciones) validados con batería de pruebas.
- [x] **2026-12-21** · Migración incremental para bloques `pdf_document` (sin subir archivos pesados a la BD), anotaciones sobre coordenadas normalizadas (`pageNumber`, `rectsJson`, `selectedText`, `noteFormatJson`, `groupTitle`, `externalUid`) y Red Conceptual (`concept_nodes`, `concept_edges`, `GET /api/lessons/:lessonId/graph`).

### Identidad visual, Diseño Flexible y Mascota
- [x] **2026-12-22** · Tema claro marfil/pergamino por defecto y modo oscuro pizarra con toggle persistente, estilos `@media print`, logo de Nodaria y mascota búho interactiva (`Activa`, `Silenciosa`, `Oculta`).
- [x] **2026-12-23** · Barra superior responsive con todas las acciones generales (`Lecciones`, `+ Nueva lección`, `+ PDF local`, `+ Video YouTube`, `+ Texto`, `Ajustes`, tema y mascota) y textos 100 % en español neutro sin jerga técnica ni nombres de programas externos.
- [x] **2026-12-26** · Secciones de lección movibles, redimensionables (100 %, 66 %, 50 %, 33 % o arrastre libre), renombrables en sitio y con modo **pantalla completa** (`⛶ Pantalla completa` / `Esc`), con persistencia completa tras recargar.
- [x] **2026-12-26** · Ventanas emergentes y diálogos propios con estética Nodaria (sin alertas nativas del navegador).
- [x] **2026-12-27** · Protección universal de viewport (`KeepInViewportDirective`) para que **todas** las ventanas emergentes, menús contextuales, barras flotantes, editores y modales se muestren siempre completos dentro de la pantalla.
- [x] **2026-12-27** · **Soporte multimonitor (`↗ Otra ventana`) con sincronización en tiempo real entre ventanas (`WindowSyncService`):** cualquier sección (PDF, Video, Mapa de conceptos o Texto) puede abrirse en una ventana aparte limpia para distribuirla en múltiples monitores, con sincronización local instantánea vía `BroadcastChannel` (nodos, aristas, anotaciones, relaciones directas PDF ↔ Video, tiempo actual del video, página del PDF, saltos por doble clic, creación de conceptos hacia el mapa en otra pantalla, tema claro/oscuro y retorno automático al cerrar o pulsar **`↙ Devolver a ventana principal`** / **`Reunir aquí`**).

### Visor de PDF Anotable, Interoperabilidad y Bandeja de Anotaciones
- [x] **2026-12-22** · Visor PDF página por página (1 o 2 páginas de ancho, ajuste automático responsive, zoom editable, navegación y almacenamiento local de archivos pesados en navegador/equipo).
- [x] **2026-12-24** · Compatibilidad bidireccional con otros lectores de PDF: lectura automática de anotaciones externas, guardado directo sobre el mismo PDF (`Guardar en PDF` / `Ctrl + S`) o descarga de copia (`Exportar copia PDF`), y acción de **reparación de PDFs dañados** (`Crear copia reparada` / `Reparar copia`).
- [x] **2026-12-25** · Resaltados y subrayados multicolor (incluyendo marcas superpuestas sobre el mismo texto), borrado real tanto de marcas creadas en Nodaria como de marcas traídas de otros lectores, y ventanas de confirmación inteligente cuando tienen conceptos vinculados.
- [x] **2026-12-25** · Diferenciación clara entre **Notas desacopladas** (movibles con línea punteada sutil hacia su texto al seleccionarlas) y **Textos libres** (editables en sitio con formato visual, redimensionables en caja y letra `A−/A+`, color de fondo opcional y exportados **sin borde** al PDF).
- [x] **2026-12-26** · Extracción fiel del texto resaltado, carga progresiva de todo el PDF con barra de progreso y botones de carga por lotes, orden exacto del PDF, agrupación dinámica por `Tipo y color` (solo combinaciones existentes) + `⚡ Crear subgrupos por tipo y color`, y subgrupos propios con índice.
- [x] **2026-12-26** · Vista **`Resumen`** continua y modo **`✋ Mover libremente`** con reacomodo real libre de superposiciones y huecos vacíos, ocultación/muestra de tipo y origen, selección simple, múltiple (`Shift` / `Ctrl`) y doble clic bidireccional PDF ↔ Anotaciones ↔ Mapa.
- [x] **2026-12-27** · Panel interactivo de **Marcadores del PDF** (izquierda por defecto, reubicable arriba/abajo/derecha, ancho y letra ajustables, creación con texto seleccionado, inserción ordenada con parpadeo respiración, arrastre para reordenar/anidar y exportación estándar al PDF).
- [x] **2026-12-27** · **Buscador de texto completo en el PDF** (`🔍 Buscar` / `Ctrl + F`) con coincidencias resaltadas, contador y distinción `Aa`.
- [x] **2026-12-27** · Redimensión vertical del sector *Anotaciones y resaltados* y de bloques/tarjetas individuales con scroll interno, botón **`⇕ Ver todo completo`** y persistencia de dimensiones.
- [x] **2026-12-27** · **Selección por recuadro arrastrando el mouse** tanto en *Anotaciones y resaltados* (Tarjetas, Resumen y Ubicación libre) como en el **PDF** (`⬚ Seleccionar`).
- [x] **2026-12-27** · **Historial desplegable de Deshacer (`↶ Deshacer` + `▾`)** en todas las secciones (barra del PDF, menú de *Anotaciones y resaltados* —incluyendo reordenamiento de tarjetas—, Mapa de conceptos, barra y bandeja de Videos y Diseño de la lección) con deshacer de a uno, elegir acción puntual o **Deshacer todos**.
- [x] **2026-12-27** · **Notas redimensionables en PDF y Videos:** las tarjetas de nota ahora cuentan con manija en la esquina inferior derecha para cambiar su ancho y alto con scroll interno y guardado persistente.
- [x] **2026-12-27** · **Orden intercambiable completo e inserción direccional en Anotaciones y resaltados (PDF y Video):** selector persistente para alternar libremente entre **`Orden del PDF`** (o **`Orden del video`**), **orden alfabético completo (`A–Z ↑` / `Z–A ↓`)** —ordenando 100 % de las tarjetas y bloques incluso en *Ubicación libre*— y **`Mi orden`** (al arrastrar tarjetas o bloques desde *Orden del PDF* o *A–Z*, el nuevo acomodo se asocia automáticamente a *Mi orden* con línea azul indicadora antes/después, soltado directo en el espacio entre dos tarjetas o al costado y empuje vertical limpio, conservándose intacto al volver desde *A–Z* u *Orden del PDF*, y volviendo completamente al *Orden del PDF* al pulsar **`Restablecer ubicación`** con soporte de **`Ctrl + Z`**).

### Red Conceptual (Mapa de Conceptos) y Reproductor de YouTube
- [x] **2026-12-25** · Lienzo infinito de **Red Conceptual** (pan con la mano, zoom, botón centrar, rellenando el 100 % de su sección), nodos redimensionables con formas y colores, conexiones personalizables (curva/recta/codo, llena/guiones/punteada, puntas intercambiables y movibles, etiqueta editable sobre la línea), título del nodo desacoplado del texto libre del PDF, detección de duplicados y origen fantasma cuando se elimina el resaltado en el PDF.
- [x] **2026-12-22** · Reproductor interactivo de **YouTube** con pausas automáticas cada 250 ms, preguntas de opción múltiple y respuesta corta, feedback inmediato, botón **Repasar pregunta**, control sin bucles al retroceder y enlace directo si el video no permite incrustación.
- [x] **2026-12-27** · **Barra unificada de creación en videos y edición completa de pausas interactivas:** el botón **`+ Pausa interactiva`** quedó junto a **`+ Nodo`**, **`+ Nota aquí`** y **`+ Texto libre aquí`** en la barra superior del video, abriendo su formulario en el mismo formato de tarjeta debajo del reproductor (pausando automáticamente el video y cerrando el editor anterior); además se incorporó **edición completa de preguntas y tiempos (`mm:ss`)**, **nodos conceptuales desde videos** con minuto/segundo exacto y **sugerencia automática de texto desde los subtítulos** si están disponibles, **notas y textos libres arrastrables y redimensionables directamente sobre el video** que aparecen exactamente desde su inicio y desaparecen al llegar a su fin (tanto en reproducción continua como al adelantar o retroceder manualmente la barra de tiempo en pausa tras saltar desde un enlace), **bandeja completa debajo del video** (notas, textos libres, relaciones directas y conceptos con las mismas funciones que el PDF: resumen/tarjetas, subgrupos, redimensión con scroll, selección por recuadro, clic derecho y deshacer) y **relaciones directas bidireccionales sin nodos forzados** entre PDF, Video, Nodos, Notas y Textos libres (de a uno o varios, con creación opcional de nodo/nota/texto libre, salto por prioridad **`PDF → Nodo → Video → Nota → Texto libre`** al doble clic y selección libre del destino con clic derecho).

### Arquitectura Freemium (Escenario C — Opción 5) · Fase 1 y Fase 2
- [x] **2026-12-27** · **Fase 1 — Base Local-First, Doble Motor (`NodariaStorageRepository`) y Preferencias de Sincronización:**
  - Contrato unificado `NodariaStorageRepository` para desacople total entre la interfaz y el motor de almacenamiento (preparado para motor Free Local/Drive y motor Plus Nube).
  - Base local persistente en navegador (`LocalNodariaDbService`) con caché de lecciones, grafos, preferencias y cola persistente de cambios pendientes agrupados (*coalesced batch sync*) para reducir drásticamente el tráfico de red y permitir estudio sin conexión (*offline*).
  - Selector de modo de almacenamiento (**Conectado con caché local** vs. **Solo en este equipo — $0 servidor**) y preferencias de sincronización (**Sincronizar todo automáticamente** vs. **Elegir manualmente qué lecciones y PDFs sincronizar**).
  - Respaldo portátil completo (**Exportar / Importar archivo `.nodaria.json`**) e indicador discreto de estado de guardado/sincronización en la barra superior.
- [x] **2026-12-27** · **Fase 2 — Motor Gratuito (\$0) Multi-Dispositivo con Google Drive (BYOS) + Videos Locales y de Drive + PWA:**
  - **Sincronización con Google Drive del usuario (`GoogleDriveSyncService`, permiso acotado `drive.file`):** inicio de sesión OAuth de Google desde el navegador sin costos de servidor (\$0), carpeta propia `/Nodaria` con sincronización independiente por lección (`lesson-<id>.json`), resolución de conflictos por fecha (`updatedAt`) + registros de borrado (`tombstones.json`), y sincronización bidireccional de PDFs en `/Nodaria/pdfs/` respetando la preferencia del usuario (**todos automáticamente**, **elegir manualmente con casillas** o **solo locales**).
  - **Reproductor de Video Unificado (`YoutubePlayerComponent` + `VideoStorageService` + `validators.ts`):** soporte completo para **YouTube**, **videos locales del equipo** (`.mp4` / `.webm` mediante File System Access API o almacenamiento local con 0 tráfico de red y revinculación sin perder notas/pausas) y **videos alojados en Google Drive** en dos modos intercambiables: (1) **Modo interactivo con pausas** (`interactive_html5` con preguntas, notas, textos libres y saltos exactos por segundo) y (2) **Modo vista simple sin pausas** (`simple_embed` compatible con cualquier formato).
  - **Aplicación instalable sin conexión (PWA):** manifiesto web (`manifest.webmanifest`), Service Worker offline (`sw.js`) con caché segura de activos estáticos y app shell, y `PwaInstallService` con botón **`⬇ Instalar app`** en la barra superior y en Ajustes.

---

## 2. Hoja de Ruta Pendiente (Por Implementar)

### Escenario C — Opción 5 (Freemium) · Fase 3: Nodaria Plus Rentable (Lanzamiento Posterior a Pruebas Gratuitas)
- [ ] **Autenticación multiusuario y gestión de cuentas:** registro/inicio de sesión (correo/contraseña y Google) con aislamiento estricto de datos por usuario (`userId`) en PostgreSQL.
- [ ] **Almacenamiento gestionado de archivos en la nube (Cloudflare R2 — $0 egreso):**
  - Generación de URLs firmadas temporales (*presigned URLs*) desde el backend para subir/descargar PDFs y archivos pesados directamente sin pasar por el servidor.
  - Control automático de cuotas (`storageUsedBytes` vs. `storageQuotaBytes`) para garantizar que los costos estén siempre cubiertos.
- [ ] **Motor de planes y pagos (2 modalidades elegibles por el usuario Plus):**
  - **Suscripción mensual / anual** con cupo de nube incluido + extras de espacio opcionales.
  - **Paquetes prepagos anuales / por uso** para usuarios que prefieren no tener débito recurrente.
  - Integración de pasarela (Merchant of Record global como Lemon Squeezy / Paddle + Mercado Pago para LATAM) con webhooks automáticos de activación/renovación/cancelación.
- [ ] **Asistente de migración Free ↔ Plus:** migración en 1 clic de lecciones locales/Drive a la Nube Nodaria al pasar a Plus, y período de gracia de 30 días con descarga completa a local/Drive si el usuario cancela.
- [ ] **Funciones exclusivas de alto valor para Plus:** historial de versiones/respaldos automáticos, compartir lecciones o mapas por enlace (solo lectura/duplicable) y futuras herramientas opcionales de estudio asistido con cupo mensual.

### Funcionalidades Pendientes del MVP Original
- [ ] **Anotador interactivo sobre bloques de texto (`+ Texto` / `rich_text`):** selección de texto, resaltado multicolor, subrayado, notas y creación de nodos conceptuales directamente desde bloques de texto plano/enriquecido.
- [ ] **Opciones de impresión y exportación limpia de lección:** diálogo de impresión eligiendo incluir o excluir resaltados, notas, resumen de anotaciones y mapa conceptual.
- [ ] **Batería de pruebas automatizadas y despliegue público (Paso 4):** pruebas unitarias/E2E y despliegue gratuito inicial para pruebas con familiares y amigos.
