# Nodaria — MVP Core (Fase 1): Frontend, Reproductor Interactivos, Anotaciones y UI

## 1. Propósito del Documento
Este documento especifica la implementación del **frontend en Angular (componentes *standalone*, Signals/RxJS y vanilla CSS)** para el **MVP Core (Fase 1)** de **Nodaria** (un único usuario de estudio).

Sirve como guía técnica para ejecutar los **Pasos 3 al 7** de `01-nodaria-mvp-spec-and-architecture.md` de forma incremental y verificable.

---

## 2. Reglas de Frontend para el MVP
1. **Estilos:** usar **vanilla CSS** (`*.component.css` y `styles.css`). Sin dependencias de frameworks CSS externos.
2. **Estado reactivo:** usar **Signals** y/o **RxJS** de forma limpia; tipar estrictamente todos los modelos y respuestas de `/api`.
3. **IDs como string:** manipular siempre los identificadores (`id`, `lessonId`, `blockId`, `checkpointId`, `annotationId`) como `string` en TypeScript.
4. **Texto base inmutable:** renderizar bloques `rich_text` partiendo de `contentJson.plainText` y aplicando segmentos/marcas en memoria al renderizar, sin modificar `plainText`.
5. **Control de bucles en YouTube:** llevar un conjunto (`Set<string>`) de `resolvedCheckpointIds` en la sesión del reproductor para que un *checkpoint* ya resuelto no dispare pausas repetidas al retroceder.

---

### 2.1 Sistema de Diseño, Tema Claro/Oscuro e Identidad Visual
- **Variables CSS globales (`frontend/src/styles.css`):** definir colores mediante custom properties en `:root` (modo claro marfil/pergamino por defecto) y `[data-theme="dark"]` (modo oscuro pizarra).
- **Paleta de colores:**
  - **Modo claro (Marfil / Pergamino):** fondo principal `#F6F1E7`, tarjetas `#FFFCF5`, texto principal `#1F2937`, borde suave `#E2D9C8`.
  - **Modo oscuro (Pizarra):** fondo principal `#141923`, tarjetas `#1D2432`, texto principal `#E5E7EB`, borde suave `#2D3748`.
  - **Acentos compartidos (Azul + Verde):** azul profundo `#2563EB` (enlaces, bordes activos, íconos), verde esmeralda `#059669` / `#10B981` (botones de confirmación, *checkpoints* resueltos, progreso), resaltado amarillo `#FEF08A` (texto anotado en modo claro) / `rgba(254, 240, 138, 0.25)` (en modo oscuro).
- **Toggle de tema:** botón accesible en la barra superior que alterna `data-theme="light" | "dark"` en `<html>` y persiste la elección en `localStorage` (`nodaria_theme`).
- **Impresión (`@media print`):** forzar siempre colores de fondo blanco/limpio y texto oscuro para ahorrar tinta, independientemente de si el usuario está en modo oscuro.
- **Activos gráficos:**
  - **Logo / Ícono de la aplicación:** `frontend/public/assets/nodaria-logo.png` (con letra **N** protagonista, libro semiabierto vertical a la izquierda y nodos a la derecha) y `favicon.ico` en `index.html`.
  - **Mascota (polilla Nodaria):** `frontend/public/assets/mascot-nodaria.png` (estática) y `frontend/public/assets/Nodaria.gif` (animada en modo activo, usadas en `mascot-widget.component.ts`).

---

## 3. Modelos TypeScript (`frontend/src/app/core/models/`)

```ts
export type MascotMode = 'active' | 'muted' | 'hidden';
export type ThemeMode = 'light' | 'dark';
export type BlockType = 'rich_text' | 'video_interactive' | 'pdf_document';
export type CheckpointQuestionType = 'multiple_choice' | 'text_input';
export type AnnotationType = 'highlight' | 'underline' | 'note';

export interface UserPreference {
  mascotMode: MascotMode;
}

export interface RichTextContent {
  title?: string;
  plainText: string;
}

export interface VideoInteractiveContent {
  title?: string;
  youtubeUrl: string;
  youtubeVideoId: string;
}

export interface PdfDocumentContent {
  title?: string;
  fileName: string;
  fileKey: string;
  totalPages: number;
  lastPage: number;
}

export interface PdfAnnotationRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface VideoCheckpoint {
  id: string;
  blockId: string;
  timestampSec: number;
  questionType: CheckpointQuestionType;
  prompt: string;
  options?: string[];
  correctOptionIndex?: number;
  referenceAnswer?: string;
  explanation?: string;
}

export interface TextAnnotation {
  id: string;
  blockId: string;
  annotationType: AnnotationType;
  colorHex: string;
  startOffset: number | null;
  endOffset: number | null;
  pageNumber: number | null;
  rectsJson: PdfAnnotationRect[] | null;
  selectedText: string | null;
  noteText?: string | null;
}

export interface ConceptNode {
  id: string;
  lessonId: string;
  label: string;
  summary: string | null;
  sourceBlockId: string | null;
  sourceAnnotationId: string | null;
  sourcePageNumber: number | null;
  posX: number | null;
  posY: number | null;
}

export interface ConceptEdge {
  id: string;
  lessonId: string;
  fromNodeId: string;
  toNodeId: string;
  relationLabel: string | null;
}

export interface LessonGraph {
  nodes: ConceptNode[];
  edges: ConceptEdge[];
}

export interface LessonBlock {
  id: string;
  lessonId: string;
  position: number;
  type: BlockType;
  contentJson: RichTextContent | VideoInteractiveContent | PdfDocumentContent;
  checkpoints?: VideoCheckpoint[];
  annotations?: TextAnnotation[];
}

export interface Lesson {
  id: string;
  bookTitle?: string | null;
  chapterOrder?: number | null;
  title: string;
  slug: string;
  description?: string | null;
  blocks: LessonBlock[];
}
```

---

## 3.5 Layout, Barra Superior Unificada, Lenguaje de UI y Tema Claro/Oscuro (`styles.css`, `ThemeService`, `WorkspaceStateService`)
- **Barra superior unificada y responsive (`app.component.html` + `WorkspaceStateService`):** concentra todas las acciones generales (`Lecciones` en desplegable, `+ Nueva lección`, `+ PDF local`, `+ Video YouTube`, `+ Texto`, `⚙ Ajustes PDF`, restaurar mascota y toggle de tema). En pantallas `<= 1024px` se compacta con un botón **`☰ Acciones`**. El área principal dedica el 100% del ancho al visor PDF y ubica el panel de **Red Conceptual** debajo del PDF.
- **Secciones de lección renombrables, en pantalla completa, multimonitor (`↗ Otra ventana`), movibles, redimensionables y lado a lado (`lesson-workspace.component.ts` + `WindowSyncService`):** todas las secciones de una lección (documentos PDF, videos de YouTube, textos de estudio y el propio Mapa de Conceptos) pueden **renombrarse in-place** (haciendo doble clic sobre el nombre o pulsando `✎`, persistiendo `contentJson.title` vía `PATCH /api/blocks/:blockId` para bloques y `graphTitle` en `localStorage` para el mapa), **ampliarse a pantalla completa** (`⛶ Pantalla completa` / `✕ Salir` o `Esc`, volviendo exactamente a su ubicación y tamaño anteriores), **desacoplarse en ventanas independientes para múltiples monitores** (`↗ Otra ventana` mediante `/?popout=1&lesson=<id>&section=<key>` con sincronización en vivo por `BroadcastChannel` vía `WindowSyncService` + `StudyLinkService` + `ThemeService`: nodos, anotaciones, relaciones directas, foco compartido, saltos por doble clic, envío de borradores de concepto al mapa remoto y reintegración automática al cerrar o pulsar `↙ Devolver a ventana principal` / `Reunir aquí`), y se renderizan dentro de un tablero flexible (`display: flex; flex-wrap: wrap;`) donde el usuario puede arrastrar la barra superior (`⋮⋮`) o pulsar `←` / `→` para mover cualquier sección a cualquier posición, elegir anchos rápidos (`100%`, `66%`, `50%`, `33%`) o arrastrar los bordes derecho e inferior para cambiar ancho (`25%–100%`) y alto (`220–1600 px`) libremente y colocar secciones lado a lado (con la sección de Mapa de Conceptos haciendo crecer el lienzo SVG al 100% del alto/ancho disponible). El orden de bloques persiste en el backend vía `PATCH /api/lessons/:lessonId/blocks/reorder`, la lección activa se recuerda en `nodaria_active_lesson_id` y toda la distribución/tamaños se guardan en `localStorage` (`nodaria_lesson_layout_${lessonId}`) con botón **`Restablecer diseño`**.
- **Reglas de redacción en UI (Copywriting):** toda la interfaz visible para el usuario se redacta en **español neutro** (tú/usted neutro, sin voseo), con explicaciones simples para cualquier persona (sin términos técnicos como *binario*, *PostgreSQL*, *IndexedDB*, *backend*, *ISO 32000*), sin nombrar programas o navegadores externos (solo *"tu navegador actual"* / *"otros lectores de PDF"*), y usando **"anotaciones, resaltados y subrayados"** en lugar de "marcas".
- **Paleta de tema con custom properties:**
  - **Modo claro (marfil/pergamino por defecto):** `--bg-page: #F6F1E7`, `--bg-surface: #FFFCF5`, `--text-primary: #1F2937`, `--border-color: #E2D9C8`.
  - **Modo oscuro (pizarra):** `--bg-page: #141923`, `--bg-surface: #1D2432`, `--text-primary: #E5E7EB`, `--border-color: #2D3748`.
  - **Acentos:** azul (`#2563EB`) y verde esmeralda (`#059669` / `#10B981`).
- **Persistencia:** el toggle de la barra superior aplica `data-theme="light" | "dark"` en `<html>` y guarda en `localStorage` (`nodaria_theme`). En `@media print` siempre fuerza fondo blanco y texto oscuro.
- **Activos en `frontend/public/`:** `favicon.ico`, `assets/nodaria-icon.png` (logo en topbar), `assets/mascot-nodaria.png` (estático/reposo/silenciado) y `assets/Nodaria.gif` (animación en modo activo).

---

## 3.6 Visor de PDF Anotable, Interoperabilidad ISO 32000 y Red Conceptual

### A. Visor PDF (`pdf-viewer.component.ts` + `PdfStorageService` + `PdfSettingsService`)
- **Almacenamiento local inteligente (File System Access API + IndexedDB por `pdfFingerprint`):**
  - En **Chrome / Edge (Chromium):** usa `window.showOpenFilePicker()` para almacenar únicamente un `FileSystemFileHandle` en IndexedDB (**0 MB duplicados** en libros de ~86.8 MB), permitiendo leer el archivo en vivo y guardar cambios directamente sobre el mismo `.pdf` (tras 1 clic de confirmación al reabrir el navegador).
  - En **Firefox / Safari:** guarda el `Blob` en IndexedDB indexado por `pdfFingerprint` (y `fileKey`) y usa descarga de copia actualizada al exportar.
  - **Revincular sin perder datos:** el botón **Revincular archivo** permite cambiar o reautorizar el PDF sin eliminar anotaciones ni nodos (a diferencia de **Eliminar bloque**, que pide confirmación y conserva los nodos para reconectarlos por `pdfFingerprint` al volver a abrir el libro).
- **Panel de Ajustes PDF (`PdfSettingsModalComponent`, `⚙ Ajustes PDF` en topbar):** detecta el navegador actual y explica en lenguaje claro las 3 preferencias configurables persistidas en `localStorage` (`nodaria_pdf_settings`): (1) escritura directa sobre el PDF (`Ctrl+S`) vs copia descargable, (2) auto-importación de marcas externas vs importación manual, y (3) modo híbrido (PostgreSQL + PDF) vs modo solo PDF (solo nodos y `lastPage` en PostgreSQL).
- **Renderizado *lazy* responsive (1 o 2 páginas), sin scroll vertical interno, manito, zoom editable y preferencias persistentes (`PdfViewPrefsService`):** renderiza solo las páginas visibles (`canvas` HiDPI + `pdfjs-dist` `TextLayer` con worker local en `/assets/pdfjs/pdf.worker.min.mjs`). El contenedor `.pdf-canvas-scroll` usa `overflow-x: auto; overflow-y: visible;` mostrando toda la altura del PDF sin scroll vertical interno; admite **zoom numérico editable** (`45%–300%`), modo **✋ Mover** (`Espacio + arrastrar`) y persiste `lastPage`, `scale`, `fitWidth`, `pageLayout` y `deletedExternalUids` por `pdfFingerprint` incluso al eliminar y revincular la sección.
- **Superposición, subrayados multicolor, Notas desacopladas vs. Texto libre redimensionable, WYSIWYG in-place y extracción fiel:**
  - El canvas se renderiza con `AnnotationMode.DISABLE` para que toda marca (propia o externa) viva en la capa interactiva de Nodaria: borrar cualquier marca la elimina visualmente al instante (sin remanentes pintados en el canvas) y la quita del PDF al guardar. Al leer páginas, `PdfAnnotationInteropService` extrae exactamente las palabras bajo cada resaltado mediante medición proporcional de ancho por carácter (y `reconcileExistingExternalAnnotations` corrige automáticamente citas sobre-capturadas previamente), clasifica textos traídos de otros lectores como `kind: 'free_text'` (ofreciendo **`Convertir en texto libre` / `Convertir en tarjeta de nota`** en clic derecho) y evita convertir `/Highlight` en tarjetas de nota.
  - Resaltados y subrayados (con paleta completa de colores) mantienen `pointer-events: none` para combinar marcas sobre el mismo texto; los clics/doble clics/clic derecho usan *hit-testing* geométrico.
  - **Notas (`kind: 'note'`)** separan su posición (`notePos`) del resaltado origen (`rectsJson`) y trazan una **línea punteada sutil** únicamente al seleccionar la nota o su resaltado; **Textos libres (`kind: 'free_text'`, incluidos `/FreeText` importados)** se renderizan transparentes por defecto o con **color de fondo personalizable (`bgColorHex`)**, editables en el lugar con formato visual en vivo (`RichNoteEditorComponent` + `DomSanitizer`), con **esquina de redimensionado** (`boxWidth`/`boxHeight`) y botones rápidos **`A−` / `A+`** (`fontSizePx`).
  - Al saltar desde un nodo del mapa al PDF (`goToPage(..., true)`), se conservan intactos el zoom, la vista actual de 1/2 páginas (sin re-renderizar si la página ya está visible) y el desplazamiento horizontal (`scrollLeft` + `inline: 'nearest'`).
  - **Historial de deshacer (`Ctrl + Z` / `↶ Deshacer` + `▾`) coordinado por `StudyLinkService`:** tanto `PdfViewerComponent` (visible en la barra superior del PDF **y** en el menú de *Anotaciones y resaltados*, cubriendo creación, edición, color, color de fondo, tamaño, movimiento, reordenamiento de tarjetas, subgrupos en lote, tablero de resumen y eliminación) como `ConceptGraphComponent` (nodos y conexiones) y `YoutubePlayerComponent` (barra superior del video y bandeja de notas) permiten deshacer cambios de a uno, elegir una acción puntual del historial o deshacer todos, limpiándose el historial del PDF al pulsar **Guardar en PDF / Exportar copia PDF**.
- **Bandeja inferior con orden intercambiable (`Orden del PDF` / `A–Z`–`Z–A` / `Mi orden`) e inserción direccional, selección múltiple (`Shift`/`Ctrl`), agrupación dinámica por Tipo y color, escaneo progresivo, vista Resumen y persistencia total:** ubicada debajo del PDF con selector persistente `traySortMode` (`'pdf' | 'alpha_asc' | 'alpha_desc' | 'custom'`) que permite intercalar libremente entre el orden natural de lectura del documento (`compareAnnotationsReadingOrder`), orden alfabético por texto limpio (`A–Z ↑` / `Z–A ↓` con `localeCompare('es')`) y el orden arbitrario del usuario (`Mi orden`, con detección direccional izquierda/derecha + soltado directo en el espacio entre dos tarjetas o al costado + barra azul indicadora antes/después y conservación intacta al cambiar temporalmente a otros órdenes). En la bandeja, un clic solo selecciona (`selectedTrayIds`), **`Shift + clic`** selecciona un rango continuo, **`Ctrl + clic`** alterna selección salteada (habilitando barra de acciones y menú contextual masivo para crear/asignar subgrupos o eliminar en lote), **doble clic** salta al origen en el PDF y **clic derecho** abre modificaciones. Incorpora el modo **`Tipo y color`** (`dynamicTypeColorGroups`) que muestra dinámicamente únicamente las combinaciones de tipo y color presentes en ese momento (*Resaltado amarillo*, *Resaltado verde*, *Subrayado azul*, *Nota amarilla*, *Texto libre*, etc.), más **`⚡ Crear subgrupos por tipo y color`** para generar o actualizar subgrupos personalizados en lote desde un checklist modal. Al elegir **`Todo el PDF`** o **`Sector`**, ejecuta un escaneo progresivo no bloqueante de las páginas aún no analizadas con **barra de progreso en vivo** y botón `Detener`, más **carga perezosa por lotes** (`Cargar más anotaciones`) para manejar libros con cientos de anotaciones. Unifica etiquetas de tipo (`Resaltado`, `Subrayado`, `Nota`, `Texto libre`, ocultando tipos con 0 elementos), diferencia subgrupos personalizados con ícono `📁`, incluye **`Ocultar / Mostrar tipo y origen`**, alternador **`Tarjetas` / `Resumen`** (`A- / A / A+` + modo **`✋ Mover libremente`** con tablero posicionable `(x, y, w, h)` para mover bloques individuales o selecciones múltiples a cualquier lado —empujando verticalmente al insertar entre bloques apilados y permitiendo colocar al costado sin desplazamientos indeseados— con soporte de `Ctrl + Z` y **`Restablecer ubicación`**), tarjetas movibles/redimensionables y persiste TODAS las preferencias de vista/bandeja (incluido ocultar lista, alcance, filtro, modo de orden, metadatos, posiciones del resumen y tamaños de tarjeta) en `PdfViewPrefsService`. En backend (`annotations.routes.ts`), `noteFormatJson` valida y persiste `fontSizePx`, `boxWidth` y `boxHeight` para que los cambios de tamaño en textos libres se conserven al recargar.

### B. Interoperabilidad Bidireccional de Anotaciones PDF (`PdfAnnotationInteropService` + `pdf-lib`)
- **Otros programas → Nodaria:** al renderizar cada página, `page.getAnnotations({ intent: 'display' })` lee anotaciones estándar incrustadas (`Highlight`, `Underline`, `Squiggly`, `Text`, `FreeText`, `Square`), convierte `quadPoints`/`rect` con `viewport.convertToViewportRectangle` a `rectsJson` (`0..1`), filtra duplicados por `externalUid` (`/NM`) o geometría aproximada y las auto-importa (si está activo en **Ajustes PDF**) o las muestra para importación manual.
- **Buscador de texto completo en el PDF (`🔍 Buscar` / `Ctrl + F`):** `PdfAnnotationInteropService.findMatchesInPageTextItems` busca palabras y frases incluso cuando cruzan múltiples `TextItem`, calcula rectángulos normalizados `0..1` con medición proporcional de caracteres y cachea el texto por página (`pageSearchTextCache`). La barra de búsqueda permite navegar con `▲ / ▼` (`Enter` / `Shift + Enter`), activar `Aa` (mayúsculas/minúsculas), saltar automáticamente a la página de cada coincidencia conservando el zoom y resaltar todas las coincidencias en la página. Además `formatNoteHtml` cachea `SafeHtml` para evitar reconstrucción del DOM y garantizar doble clic confiable sobre cualquier parte de textos libres y notas.
- **Panel interactivo, redimensionable y movible de Marcadores PDF (`extractDocumentBookmarks` + `/Outlines` ISO 32000):** extrae el índice jerárquico de marcadores del documento (`pdfDoc.getOutline()`) con destino exacto (`pageNumber`, `destY`) y lo muestra en un panel acoplable (`left` por defecto, con botones `◧ / ◨ / ⬒ / ⬓` para moverlo a izquierda, derecha, arriba o abajo, **borde arrastrable** para modificar ancho/alto, botones **`A−` / `A+`** de tamaño de letra y visibilidad/medidas persistidas en `PdfViewPrefsService`). Al hacer clic en un marcador salta a su página y muestra una banda de destaque (`.pdf-bookmark-highlight`) en el punto exacto. Permite crear nuevos marcadores/submarcadores (prellenando automáticamente el texto seleccionado si hay selección activa, insertándolos en el orden exacto de lectura `(pageNumber, destY)` del PDF y destacándolos con animación de respiración `@keyframes bmBreathe` + scroll automático en la lista), **reordenarlos o anidarlos mediante drag & drop**, renombrarlos, eliminarlos y guardar el árbol `/Outlines` ISO 32000 al exportar/guardar el PDF.
- **Nodaria → Otros programas:** al pulsar **Guardar en PDF** (`Ctrl+S`) o **Exportar copia PDF**, se usa un motor de escritura en dos niveles: primero `pdf-lib` (limpiando anotaciones previas `nodaria-*` por `/NM`, escribiendo `/Highlight`, `/Underline`, `/Text`, `/FreeText` con `/Border [0 0 0]`, `/BS << /W 0 >>` y `/C []` transparente —o `/C [r g b]` solo si se eligió fondo de color, siempre sin borde—, `/Outlines` para marcadores creados/editados, `/QuadPoints`, `/Contents` UTF-16BE); si un PDF escaneado o antiguo tiene objetos que fallan en el parser estricto de `pdf-lib`, entra automáticamente el respaldo de **guardado incremental nativo de `pdfjs-dist`** (`annotationStorage` + `saveDocument()`), que solo anexa los cambios de las páginas modificadas al final del documento. En Chrome/Edge escribe directo al archivo en disco mediante `createWritable()` (solicitando permiso de escritura en el instante del clic); en otros navegadores descarga `<nombre>-nodaria.pdf`.
- **Reparación estructural en navegador (`PdfRepairService` + `@neslinesli93/qpdf-wasm`):** cuando el motor usa el respaldo incremental por daño estructural del PDF original (o cuando el usuario pulsa **`Reparar copia`**), se carga bajo demanda `assets/qpdf/qpdf.js` + `assets/qpdf/qpdf.wasm` (0 KB en el bundle inicial) y ejecuta una cascada de recuperación multietapa: (0) recorte de bytes basura/BOM previos a `%PDF-`, (1) QPDF estándar (`--warning-exit-0 --object-streams=disable`), (2) `--ignore-xref-streams`, (3) retroceso hasta las últimas 8 revisiones `%%EOF` para descartar actualizaciones incrementales dañadas, (4) reindexación en bloques de 4 MB con descompresión de flujos `/Type /ObjStm` vía `DecompressionStream` y reconstrucción de tabla `xref` clásica + QPDF, y (5) reescritura tolerante con `pdf-lib`. Luego vuelve a incrustar las anotaciones de Nodaria con `pdf-lib`, guarda una copia nueva (`*-reparado.pdf` vía `showSaveFilePicker` o descarga) y la reconecta automáticamente al bloque sin perder anotaciones ni nodos.

### C. Red Conceptual en Lienzo Infinito y Sincronización Bidireccional (`concept-graph.component.ts` + `StudyLinkService`)
- Ubicada debajo del visor de PDF (o en cualquier posición del tablero de secciones) sobre un **lienzo SVG infinito** que **siempre llena el 100% del alto y ancho de su sección** (`:host`, `.graph-panel`, `.svg-wrapper` en flex column `height: 100%`), con **cursores SVG de alto contraste** (relleno blanco + contorno oscuro `#111827` visibles en modo claro y oscuro), **selección por recuadro arrastrando el mouse** (`⬚ Seleccionar`), **selección múltiple con `Shift` y `Ctrl`** (arrastre grupal con `batch_move_nodes` undo y borrado en lote), pan con la mano (`✋ Mover` / `Espacio + arrastrar`), zoom (`Ctrl + rueda`), botón **Centrar** y **persistencia de viewport** (`nodaria_graph_viewport_${lessonId}`) al recargar o cerrar.
- **Creación/edición WYSIWYG siempre visible, separación de campos nodo/PDF, formas, colores y nodos redimensionables:** al crear o editar un concepto aparece un editor flotante posicionado con `position: fixed` acotado al viewport (`worldToViewportPos`, nunca recortado por los bordes del mapa ni la pantalla) con vista previa real, formato visual de texto (`RichNoteEditorComponent`), colores de fondo y 6 formas (`rounded`, `rect`, `pill`, `ellipse`, `diamond`, `hexagon`). El campo superior (`labelHtml`/`label`) modifica únicamente el texto visible en el nodo (sin tocar textos libres ni anotaciones del PDF); solo al editar el campo inferior (`summary`) se sincroniza con la anotación vinculada. Cada nodo cuenta con un **tirador en su esquina inferior derecha** para redimensionarlo libremente (`width`/`height` persistidos en `styleJson`), ajustando al instante su forma, `<foreignObject>` y puertos de conexión.
- **Conexiones reacomodables, popover cercano y etiquetas centradas sobre la línea:** arrastrar desde los 4 puertos crea una conexión; al seleccionarla aparece un **popover compacto de formato cerca de la conexión** y los controles de **puntas inicio/fin** y **rombo de curvatura** se renderizan en la capa SVG superior encima de todos los nodos para arrastrarlos libremente a otro lado u otro concepto. Las etiquetas se editan **in-place** con formato WYSIWYG (`DomSanitizer`), se renderizan centradas exactamente encima de la línea mediante `.edge-label-center` dentro de `<foreignObject>` y se deslizan estrictamente sobre la trayectoria (`labelT ∈ [0.15, 0.85]`), acompañando siempre a la conexión al mover nodos.
- **Mostrar/ocultar orígenes, menú contextual, `Delete`, borrado inteligente y duplicados:** botón en cabecera para alternar visibilidad de `PDF · pág. X` (`nodaria_graph_show_origins`); clic derecho abre acciones; `Delete`/`Supr` elimina (preguntando en modal Nodaria si borrar también la marca PDF vinculada); duplicados avisan con **Ir al existente** / **Crear duplicado**.
- **Navegación por doble clic, origen fantasma, foco relacionado y sincronización (`StudyLinkService`):** doble clic en una anotación del PDF (resaltado, subrayado, nota o texto libre) centra su nodo si está vinculada, o salta y selecciona esa anotación en *Anotaciones y resaltados* si no tiene nodo (creación de nodo solo desde clic derecho); doble clic en nodo salta al PDF (resaltando todos los objetos relacionados, o iluminando el origen fantasma si la marca fue borrada). Editar texto en nota, bandeja o nodo propaga automáticamente el cambio.

---

## 4. Reproductor Interactivo Unificado (YouTube, Video Local y Google Drive) + Sincronización BYOS + PWA

### 4.0 Fuentes Soportadas (`sourceType`) y Adaptador Unificado
- **`youtube`** *(por defecto)*: YouTube IFrame Player API + extracción de subtítulos (`/api/youtube/transcript`) + pausas, notas, textos libres, nodos y relaciones.
- **`local_file`** (`VideoStorageService`): videos locales (`.mp4` / `.webm`) mediante File System Access API (`FileSystemFileHandle` sin duplicar espacio) o IndexedDB con reproductor nativo HTML5 `<video controls>`, 0 tráfico de red, revinculación sin pérdida de anotaciones y las mismas pausas interactivas, notas y saltos por segundo.
- **`google_drive`** (`GoogleDriveSyncService`): extrae `driveFileId` desde enlaces de Drive y permite alternar entre:
  - **`interactive_html5`**: descarga autenticada vía Drive API (`drive.file`) en reproductor HTML5 `<video>` con pausas, notas, textos libres y saltos por segundo.
  - **`simple_embed`**: `<iframe>` a `https://drive.google.com/file/d/<id>/preview` compatible con cualquier formato de video sin pausas automáticas.
- **Sincronización gratuita multi-dispositivo (`GoogleDriveSyncService`) y PWA (`PwaInstallService`, `manifest.webmanifest`, `sw.js`):** sincronización por lección (`lesson-<id>.json`), `tombstones.json` y carpeta `/Nodaria/pdfs/` respetando la política de PDFs (`auto_all` / `selective` / `never`), más instalación offline en PC, tablet y móvil.

### 4.1 Extracción de `youtubeVideoId`
Soporte mínimo recomendado en helper puro:
- URLs tipo `[https://www.youtube.com/watch?v=VIDEO_ID](https://www.youtube.com/watch?v=VIDEO_ID)` (con parámetros extra como `&t=...` o `&list=...`).
- URLs cortas `[https://youtu.be/VIDEO_ID](https://youtu.be/VIDEO_ID)`.
- URLs tipo `[https://www.youtube.com/embed/VIDEO_ID](https://www.youtube.com/embed/VIDEO_ID)` o `/shorts/VIDEO_ID`.
- ID directo de 11 caracteres (`[a-zA-Z0-9_-]{11}`).

### 4.2 Carga de YouTube IFrame Player API
- Inyectar el script `[https://www.youtube.com/iframe_api](https://www.youtube.com/iframe_api)` una sola vez en el documento si `window.YT?.Player` aún no existe.
- Crear la instancia `YT.Player` en un contenedor DOM dedicado, escuchando `onReady`, `onStateChange` y `onError`.

### 4.3 Lógica de Pausa sin Bucles
1. Mientras el reproductor está en estado `PLAYING` (`YT.PlayerState.PLAYING === 1`) y no hay un modal abierto:
   - Consultar `currentSec = Math.floor(player.getCurrentTime())` cada **250 ms**.
   - Buscar el primer *checkpoint* ordenado por `timestampSec` donde:
     - `checkpoint.timestampSec <= currentSec`
     - `!resolvedCheckpointIds.has(checkpoint.id)`
     - `checkpoint.id !== activeCheckpoint?.id`
2. Al encontrarlo:
   - Llamar a `player.pauseVideo()`.
   - Abrir `checkpoint-modal.component.ts` con el *checkpoint* seleccionado.
3. Al responder en el modal:
   - Enviar `POST /api/checkpoints/:checkpointId/attempt` (si falla la red, permitir continuar igual con aviso local para no bloquear el estudio).
   - Mostrar feedback (`isCorrect` si es `multiple_choice`, o confirmación y `referenceAnswer` si es `text_input`, más `explanation` si existe).
   - Al pulsar **Continuar**:
     - Agregar `checkpoint.id` a `resolvedCheckpointIds`.
     - Cerrar el modal y llamar a `player.playVideo()`.
4. **Barra de estudio unificada y creador/editor en tarjeta:** en la barra superior del video (`.yt-study-bar`) conviven `+ Nodo en mm:ss`, `+ Nota aquí`, `+ Texto libre aquí`, **`+ Pausa interactiva`** y `🔗 Relacionar con PDF`. Al pulsar `+ Pausa interactiva` (o **Editar** en una pausa de la lista) se pausa automáticamente el video, se cierra cualquier otro editor abierto y se despliega el formulario `.yt-composer.card` justo debajo del video con el mismo diseño que el de notas y textos libres.
5. **Botón "Repasar pregunta":** en la lista de *checkpoints* del video, permitir que el usuario abra manualmente cualquier pregunta para repasarla sin bloquear la reproducción normal.
6. **Manejo de errores (`onError`):** si el código es `101` o `150` (inserción deshabilitada por el creador) u otro error (`2`, `5`, `100`), mostrar un mensaje claro y un enlace directo a `[https://www.youtube.com/watch?v=](https://www.youtube.com/watch?v=)<id>`.

---

## 5. Texto Anotable por *Offsets* (`annotatable-text.component.ts`)

### 5.1 Cálculo Seguro de `startOffset` y `endOffset`
- El componente renderiza el texto base inmutable (`plainText`) dentro de un contenedor con atributo `data-plain-text` o referencia directa al string `plainText`.
- Cuando el usuario suelta el mouse/selección (`mouseup` / `selectionchange` validado):
  - Verificar que `selection` no esté vacía y que el `Range` pertenezca por completo al contenedor del bloque.
  - Obtener el texto seleccionado (`selectedText = selection.toString()`). Si `selectedText.trim().length === 0`, ignorar.
  - Calcular `startOffset` y `endOffset` midiendo la longitud de caracteres desde el inicio del texto del contenedor hasta el inicio y fin del `Range` (normalizando si hay nodos de texto divididos por `<mark>`/`<span>` de anotaciones previas).
  - Asegurar `0 <= startOffset < endOffset <= plainText.length`.
- Mostrar una barra flotante pequeña cerca de la selección con:
  - **Resaltar** (`annotationType: 'highlight'`, color por defecto `#FEF08A` o selector de 3–4 colores suaves).
  - **Subrayar** (`annotationType: 'underline'`).
  - **Nota** (`annotationType: 'note'`, abre input/textarea para `noteText`).

### 5.2 Renderizado de Marcas sobre `plainText`
- Ordenar las anotaciones del bloque por `startOffset` ascendente y luego `endOffset` ascendente.
- Dividir `plainText` en segmentos no superpuestos (o anidar/aplicar clases CSS según `annotationType`):
  - `highlight`: `<mark class="ann-highlight" [style.backgroundColor]="ann.colorHex">...</mark>`
  - `underline`: `<span class="ann-underline">...</span>`
  - `note`: `<span class="ann-note-anchor" ...>...</span>` + indicador/panel para ver o editar `noteText` y botón **Eliminar**.

---

## 6. Impresión y Exportación a PDF (`print-options-modal` + `@media print`)

### 6.1 Opciones en el Modal
Antes de llamar a `window.print()`, el usuario elige:
- `includeMarks` (`boolean`, por defecto `true`): incluir resaltados y subrayados.
- `includeNotes` (`boolean`, por defecto `true`): incluir notas asociadas al texto.

Al confirmar, se aplican clases en el contenedor de la lección:
- Si `includeMarks` es `false`: agregar clase `print-no-marks`.
- Si `includeNotes` es `false`: agregar clase `print-no-notes`.

### 6.2 Reglas Clave en `@media print` (Vanilla CSS)
- Ocultar `.no-print`, barras de navegación, botones de edición, reproductores interactivos (`iframe`) y widget de mascota (`display: none !important`).
- Mostrar una tarjeta `.print-video-card` por cada bloque `video_interactive` indicando título y URL de YouTube.
- Activar `-webkit-print-color-adjust: exact` y `print-color-adjust: exact` para conservar resaltados cuando `includeMarks` esté activo.
- Si tiene `.print-no-marks`: quitar fondo de `.ann-highlight` y quitar `text-decoration` de `.ann-underline`.
- Si tiene `.print-no-notes`: ocultar `.ann-note-box` / `.ann-note-indicator`.
- Aplicar `break-inside: avoid` en `.lesson-block` y tarjetas para evitar cortes feos entre hojas A4.

---

## 7. Mascota Motivadora Silenciable (`mascot.service.ts` + `mascot-widget.component.ts`)

### 7.1 Estados y Persistencia
- Estados posibles (`MascotMode`):
  - `'active'`: visible y muestra mensajes motivadores breves durante 4–5 segundos.
  - `'muted'`: visible en modo discreto, sin mostrar mensajes emergentes ni animaciones llamativas.
  - `'hidden'`: oculta en la pantalla (con opción accesible desde la barra/menú superior de la lección para volver a mostrarla si el usuario quiere).
  - **Imagen de la mascota:** renderizar `assets/mascot-nodaria.png` (estática) y `assets/Nodaria.gif` (animada cuando está activa celebrando o al pasar el mouse) dentro de `mascot-widget.component.ts` con `alt="Mascota polilla Nodaria"`.
- Al cambiar de modo:
  1. Actualizar Signal/BehaviorSubject en `MascotService`.
  2. Guardar en `localStorage` (`nodaria_mascot_mode`).
  3. Llamar a `PATCH /api/preferences` con `{ mascotMode }`.

### 7.2 Eventos de Disparo en el MVP
- `onLessonLoaded(title)`: mensaje breve de bienvenida/foco.
- `onCheckpointAnswered(isCorrect)`: refuerzo positivo o ánimo para repasar.
- `onAnnotationSaved(type)`: reconocimiento breve al marcar o anotar un concepto.
- `onPrintTriggered()`: mensaje breve de cierre/repaso.

---

## 8. Orden de Pruebas en Frontend (Pasos 3 al 7)
1. **Paso 3:** probar `youtube-player` y `checkpoint-modal` con un video real de YouTube y verificar que pause y reanude sin bucles al hacer *seek* hacia atrás.
2. **Paso 4:** probar `lesson-editor` creando lección, agregando bloques `rich_text` y `video_interactive`, reordenando y capturando `Math.floor(player.getCurrentTime())`.
3. **Paso 5:** probar `annotatable-text` resaltando, subrayando y agregando/editando/borrando notas, recargando la página para validar `startOffset` y `endOffset`.
4. **Paso 6:** probar `print-options-modal` y `@media print` en *"Guardar como PDF"* con marcas/notas, solo marcas y versión limpia.
5. **Paso 7:** probar `mascot-widget` en los modos `active`, `muted` y `hidden` y verificar persistencia tras recargar.
6. **Paso 8 (UX/UI, navegación PDF y responsivo):** verificar flechas flotantes laterales sobre el PDF (se ocultan automáticamente al editar/escribir notas o textos libres), navegación con `Alt + ←/→`, `Alt + rueda` (y opción opcional en el menú `Más`) y swipe táctil, nueva agrupación en 2 filas de la barra PDF y 3 zonas en la barra superior con íconos SVG, y adaptación responsiva en escritorio, tablet y móvil.