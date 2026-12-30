# Nodaria — MVP Core (Fase 1): Especificación, Arquitectura y Guía Incremental

## 1. Propósito del Documento y Alcance del MVP
Este documento define el **MVP Core (Fase 1)** de **Nodaria**, una aplicación web de estudio personal diseñada para **un único usuario** (quien crea sus propias lecciones/capítulos, carga bloques de texto enriquecido y videos de YouTube, configura pausas interactivas, resalta/subraya/anota textos, imprime o exporta a PDF con o sin marcas y utiliza una mascota motivadora silenciable).

### 1.1 Qué SÍ incluye este MVP (Fase 1)
- **Perfil único de estudio:** sin roles múltiples (`teacher`/`student`), sin cursos grupales ni permisos complejos. Todo pertenece al usuario de estudio (`owner`).
- **Lecciones ordenadas por bloques y diseño flexible:** creación, lectura, edición básica, reordenamiento por arrastre (`⋮⋮`), cambio de ancho/alto y disposición lado a lado (100%, 66%, 50%, 33% o redimensionado libre) de cualquier sección (`rich_text`, `video_interactive`, `pdf_document` y el panel de Red Conceptual), con la barra de lecciones y creación ubicada en la parte superior para liberar el ancho completo de estudio.
- **Visor de PDF anotable (`pdf_document`) e interoperabilidad bidireccional:** renderizado *lazy* página por página con `pdfjs-dist`, almacenamiento del archivo local en **IndexedDB** (sin guardar binarios ni base64 en PostgreSQL, apto para libros pesados de ~86 MB+), ajuste responsive al ancho disponible con vista de **1 o 2 páginas**, selección sobre texto y sobre diagramas/ilustraciones (`rectsJson` normalizados `0..1`), persistencia de `lastPage`, lectura/importación de marcas creadas en otros visores de PDF (Acrobat, Edge, Chrome, Preview, Foxit) y exportación de PDF con anotaciones estándar ISO 32000 mediante `pdf-lib`.
- **Red conceptual interactiva por lección:** mapa SVG ubicado debajo del visor de PDF con nodos (`concept_nodes`) y conexiones etiquetadas (`concept_edges`), creación directa de nodos desde selecciones/anotaciones del PDF, posicionamiento *drag & drop* (`posX`/`posY`) y salto directo a `sourcePageNumber` en el PDF al hacer clic en un nodo.
- **Reproductor interactivo de YouTube:** integración mediante **YouTube IFrame Player API** guardando solo el `youtubeVideoId` (costo $0 de alojamiento de video).
- **Pausas interactivas (*checkpoints*):** detención automática en `timestamp_sec` con preguntas `multiple_choice` o `text_input`, retroalimentación inmediata y prevención de bucles al retroceder o reintentar.
- **Texto anotable por *offsets*:** resaltar, subrayar y agregar notas guardando `start_offset` y `end_offset` sobre el texto plano base sin mutar el contenido original.
- **Impresión y exportación a PDF (`@media print`):** modal previo a `window.print()` para elegir entre versión con resaltados/subrayados/notas o versión limpia, ocultando navegación/controles, forzando fondo claro y texto oscuro, convirtiendo videos en tarjetas de referencia con URL y respetando cortes de página.
- **Identidad visual, tema claro/oscuro y mascota motivadora silenciable:** modo claro marfil/pergamino por defecto y modo oscuro pizarra persistidos en `localStorage` (`nodaria_theme`), logo propio y widget flotante de la mascota polilla **Nodaria** (con animación `Nodaria.gif` en modo activo y versión estática `mascot-nodaria.png` en reposo/modo silenciado) con estados **Activa / Silenciada / Oculta** persistidos en `localStorage` y en base de datos.

### 1.2 Qué NO incluye este MVP (Fases Posteriores)
- Red conceptual global entre múltiples libros/lecciones ni ventanas emergentes (*modals/drawers*) de consulta cruzada de otros libros o capítulos.
- Importador automático de archivos `.docx`, ni bloques de audio o GIFs subidos por el usuario.
- Módulo de exámenes formales ni integración con Google Meet.
- Integración con IA (BYOK para DeepSeek / Gemini), exportación/importación de paquetes `.json`, calendario con alarmas/`.ics` o sincronización en la nube de binarios PDF.

---

## 2. Stack Tecnológico y Principios de Ingeniería
- **Frontend:** **Angular 18** (componentes *standalone*, Signals/RxJS para estado reactivo) + **vanilla CSS** (sin frameworks CSS pesados, para control absoluto de overlays, marcas de texto, visor PDF, grafo SVG, tema claro/oscuro, mascota flotante y `@media print`) + **`pdfjs-dist`** (renderizado y lectura de anotaciones PDF) + **`pdf-lib`** (exportación de PDF con anotaciones estándar ISO 32000) + **IndexedDB** (almacenamiento local de archivos PDF).
- **Backend:** API REST en **Node.js + TypeScript + Express + Prisma ORM** conectada a **PostgreSQL**.
- **Reglas estrictas para la IA de código:**
  1. Implementar **un paso incremental a la vez**; no adelantar funcionalidades de fases futuras.
  2. Mantener tipado estricto en TypeScript y contratos JSON claros entre frontend y backend.
  3. Usar **vanilla CSS** en los componentes y hojas `@media print` explícitas.
  4. Evitar bucles de pausa en el reproductor de YouTube: registrar `checkpointId` resueltos/omitidos en el estado de sesión del reproductor.
  5. Preservar siempre el texto base inmutable y calcular anotaciones mediante `start_offset` y `end_offset`.

---

## 3. Historias de Usuario y Criterios de Aceptación

### HU-01: Crear y organizar lecciones/capítulos con bloques de texto y video
- **Historia:** Como usuario de Nodaria, quiero crear una lección o capítulo de un libro y agregar bloques de texto enriquecido (`rich_text`) y videos de YouTube (`video_interactive`) en el orden que elija.
- **Criterios de aceptación:**
  - Puedo crear una lección con `title`, `description` opcional, `book_title` opcional (para agrupar capítulos de un mismo libro) y `chapter_order` opcional.
  - Puedo extraer el `youtubeVideoId` desde una URL estándar de YouTube (`watch?v=`, `youtu.be/`, `embed/`) o ID directo.
  - Puedo agregar bloques `rich_text` (texto plano o con párrafos/formato básico), `video_interactive` y `pdf_document`, **cambiar el nombre de cualquier sección** (incluyendo el mapa de conceptos) con doble clic o desde el botón `✎`, **poner cualquier sección en pantalla completa** (`⛶ Pantalla completa` y volver a su tamaño anterior con `✕ Salir` o `Esc`), mover cualquier sección a cualquier posición mediante arrastre o botones `← / →`, cambiar su ancho y alto libremente (o usar preajustes 100%, 66%, 50%, 33% para colocar secciones lado a lado) y persistir títulos y orden de bloques en PostgreSQL y las medidas del diseño localmente.

### HU-02: Configurar pausas interactivas (*checkpoints*) en un video
- **Historia:** Como usuario de Nodaria, quiero definir preguntas en segundos exactos de un video de YouTube para detener la reproducción y responder.
- **Criterios de aceptación:**
  - Existe un botón **"Capturar segundo actual"** que lee `player.getCurrentTime()` y completa `timestamp_sec`.
  - Puedo crear *checkpoints* de tipo `multiple_choice` (con opciones e índice correcto) o `text_input` (con consigna y respuesta/palabras clave de referencia opcionales).
  - Puedo listar y eliminar *checkpoints* de un bloque de video.

### HU-03: Ejecutar pausas interactivas sin bucles de reproducción
- **Historia:** Como usuario de Nodaria, quiero que el video se pause automáticamente al alcanzar un *checkpoint*, mostrar la pregunta y reanudar al responder, sin que el reproductor se trabe si retrocedo o repaso.
- **Criterios de aceptación:**
  - Al reproducir, el sistema monitorea el tiempo actual y llama a `pauseVideo()` cuando `currentTime >= checkpoint.timestamp_sec` para un *checkpoint* pendiente.
  - Al enviar la respuesta, se muestra feedback (correcto/incorrecto o registro de respuesta abierta + explicación si existe) y un botón **Continuar** que llama a `playVideo()`.
  - Un *checkpoint* ya resuelto en la sesión no vuelve a pausar automáticamente al retroceder la barra de progreso, salvo que el usuario pulse explícitamente **"Repasar pregunta"**.
  - Si YouTube dispara error de reproducción o *embedding* (`101` / `150`), se muestra un aviso claro sin romper la página.

### HU-04: Resaltar, subrayar y agregar notas sobre el texto
- **Historia:** Como usuario de Nodaria, quiero seleccionar texto en un bloque `rich_text` para resaltarlo, subrayarlo o adjuntarle una nota personal.
- **Criterios de aceptación:**
  - Al seleccionar texto dentro de un bloque `rich_text`, aparece una barra contextual con acciones: **Resaltar**, **Subrayar** y **Nota**.
  - Se calculan y persisten `start_offset` y `end_offset` relativos al texto base del bloque, junto con `annotation_type`, `color_hex` y `note_text` opcional.
  - Al recargar la página, las marcas y notas se renderizan sobre el texto y permiten editar la nota o eliminar la anotación.

### HU-05: Imprimir o exportar a PDF eligiendo incluir o excluir marcas
- **Historia:** Como usuario de Nodaria, quiero imprimir en papel o guardar en PDF una lección eligiendo si incluyo mis resaltados, subrayados y notas o si quiero una versión limpia.
- **Criterios de aceptación:**
  - Un botón **"Imprimir / PDF"** abre un selector con opciones: *Incluir resaltados y subrayados* y *Incluir notas*.
  - Al confirmar, se aplican clases CSS correspondientes (`print-clean`, `print-with-highlights`, `print-with-notes`) y se invoca `window.print()`.
  - En `@media print`, se ocultan menús, barras de herramientas y controles interactivos; los videos de YouTube se muestran como tarjeta de referencia con título y enlace; y los bloques evitan cortes abruptos a la mitad.

### HU-06: Mascota motivadora silenciable y ocultable
- **Historia:** Como usuario de Nodaria, quiero una mascota motivadora con mensajes breves y discretos que pueda silenciar u ocultar cuando lo necesite.
- **Criterios de aceptación:**
  - La mascota polilla Nodaria muestra mensajes cortos y animación discreta (`Nodaria.gif`) ante eventos como cargar lección, vincular PDF, guardar una anotación, crear nodos/aristas o responder una pausa, sin bloquear clics en el contenido principal.
  - Incluye controles accesibles para alternar entre **Activa**, **Silenciada** (imagen estática `mascot-nodaria.png`, sin mensajes emergentes ni animaciones) y **Oculta** (con botón para volver a mostrarla en la barra superior).
  - El estado elegido se guarda en `localStorage` (`nodaria_mascot_mode`) y se sincroniza con el backend (`PATCH /api/preferences`).

### HU-07: Visualizar y anotar documentos PDF locales a ancho completo (1 o 2 páginas)
- **Historia:** Como usuario de Nodaria, quiero cargar libros o apuntes en PDF (incluso archivos pesados) sin subirlos a PostgreSQL, ver la página completa en vertical sin scroll interno (solo scroll horizontal al hacer zoom), conservar mis preferencias de vista aunque elimine y revincule la sección, combinar múltiples anotaciones y subrayados de distintos colores sobre el mismo texto, diferenciar entre notas desacopladas (con línea punteada sutil al seleccionar) y texto libre editable en el lugar, eliminar también marcas traídas de otros lectores con confirmación inteligente si tienen conceptos asociados, y organizar todo en subgrupos con índice.
- **Criterios de aceptación:**
  - Al agregar un bloque `pdf_document`, el binario del PDF se almacena localmente en disco/IndexedDB por `fileKey`, y PostgreSQL guarda únicamente `{ title, fileName, fileKey, pdfFingerprint, totalPages, lastPage, deletedExternalUids? }` (rechazando base64/`data:` en `fileKey`).
  - **Sin scroll vertical interno y preferencias persistentes:** el visor muestra toda la extensión vertical de la(s) página(s) según el zoom elegido (`overflow-y: visible`, scroll horizontal solo cuando supera el ancho), incluye herramienta **✋ Mover** (`Espacio + arrastrar`), **zoom numérico editable** (`45%–300%`), vista de **1 o 2 páginas**, y persiste `lastPage`, `scale`, `fitWidth` y `pageLayout` por `pdfFingerprint` (incluso si se elimina y vuelve a agregar la sección PDF).
  - **Superposición, subrayados multicolor y deselección limpia:** las capas de resaltado y subrayado no bloquean `textLayer`, admiten múltiples colores también en subrayados, permiten combinar varias anotaciones sobre el mismo texto y deseleccionan automáticamente al hacer clic fuera para leer con claridad.
  - **Notas desacopladas vs. Texto libre redimensionable (WYSIWYG in-place):**
    - **`+ Nota`** (y notas asociadas a un texto): tarjeta desplegable arrastrable cuya posición (`notePos`) es independiente del resaltado; al mover la nota el resaltado queda fijo en el texto y aparece una **línea punteada sutil** que los une únicamente al seleccionar la nota o su resaltado.
    - **`+ Texto libre`** (y `/FreeText` importados de otros lectores): texto libre directo sobre el PDF (transparente por defecto o con **color de fondo personalizable** desde la paleta o `Sin fondo`), editable en el mismo lugar, arrastrable, **redimensionable** (esquina inferior derecha para ancho/alto y botones rápidos **`A−` / `A+`** para tamaño de letra) y eliminable.
    - Todas las ediciones de notas y textos libres usan editor **WYSIWYG visual** (`RichNoteEditorComponent`, sin códigos visibles) con negrita, cursiva, subrayado, viñetas, color y tamaño de letra.
  - **Buscador de texto completo en el PDF (`🔍 Buscar` / `Ctrl + F`):** busca palabras o frases completas en todo el documento de forma progresiva (con caché en memoria por página), distingue mayúsculas opcionalmente (`Aa`), muestra el contador de coincidencias (`X / Y`), navega con `▲ / ▼` (`Enter` / `Shift + Enter`) y resalta visualmente todas las coincidencias en cada página destacando la coincidencia activa.
  - **Panel interactivo, redimensionable y movible de marcadores PDF (ISO 32000 `/Outlines`):** si el PDF contiene marcadores, se muestran automáticamente en un panel lateral a la **izquierda** por defecto, que el usuario puede ocultar/mostrar (`📑 Marcadores`), **redimensionar arrastrando su borde**, ajustar el **tamaño de letra (`A−` / `A+`)** y mover a **izquierda, derecha, arriba o abajo**. Al hacer clic en un marcador salta a su página y **destaca el punto exacto** en el PDF. Permite buscar, crear nuevos marcadores y submarcadores (desde el panel, desde la barra flotante al seleccionar texto —**prellenando automáticamente el texto seleccionado** para aceptarlo o editarlo— o con clic derecho en el PDF), ubicándolos **automáticamente en su posición del orden del PDF** con un **destaque de respiración suave** para confirmar visualmente su creación; también admite **arrastrar marcadores** para reordenarlos o anidarlos, renombrarlos, eliminarlos y guardarlos en el archivo PDF con estándar ISO 32000 para verlos en otros lectores.
  - **Deshacer cambios con `Ctrl + Z` (hasta guardar):** el visor de PDF y el mapa de conceptos registran un historial de cambios recientes (creaciones, ediciones, colores, fondos, tamaños, movimientos, subgrupos y borrados) para deshacer paso a paso con **`Ctrl + Z`** o el botón **`↶ Deshacer`**, reiniciando el historial del PDF al guardar los cambios en el archivo.
  - **Eliminación real de marcas previas, textos libres externos y extracción fiel por carácter:** el visor desactiva el pintado estático de anotaciones en el canvas (`AnnotationMode.DISABLE`) y gestiona todas las anotaciones en su propia capa interactiva: reconcilia textos libres traídos de otros lectores como `kind: 'free_text'` (nunca como tarjeta de nota, con opción en el menú contextual de convertir entre nota y texto libre) y extrae exactamente las palabras resaltadas mediante medición proporcional de caracteres (refrescando automáticamente citas sobre-capturadas previamente). Al eliminar cualquier marca (de Nodaria o de otros lectores) desaparece al instante del visor y de la lista, y se elimina del propio PDF al guardar. Si tiene nodos vinculados, se abre una ventana emergente estilo Nodaria para elegir qué borrar.
  - **Bandeja de anotaciones en orden exacto del PDF, selección múltiple (`Shift`/`Ctrl`), agrupación dinámica por Tipo y Color, carga progresiva, vista Resumen continua y preferencias persistentes:** ubicada debajo del PDF en el mismo orden de lectura en el que aparecen las anotaciones en el documento (página, posición vertical y horizontal). Un clic solo selecciona (con **selección por rango usando `Shift + clic`** y **selección salteada usando `Ctrl + clic`** para crear o asignar subgrupos masivamente desde la barra de selección o el menú contextual), **doble clic lleva al origen en el PDF** y **clic derecho** (o `⋮`) abre las acciones de modificación. Incluye filtro por **páginas visibles**, **Todo el PDF** o **Sector** (**escaneando progresivamente las páginas faltantes del PDF con barra de progreso en vivo y carga perezosa por lotes**), **agrupación rápida dinámica por Tipo y color** (que refleja automáticamente solo las combinaciones existentes en ese momento: *Resaltado amarillo*, *Resaltado verde*, *Subrayado azul*, *Nota amarilla*, *Texto libre*, etc., actualizándose al instante al crear, cambiar color o borrar), **Color**, **Tipo** o **Página**, botón **`⚡ Crear subgrupos por tipo y color`** para convertir en un clic las categorías existentes en subgrupos propios, y **subgrupos personalizados** (`📁`). Incluye botón **`Ocultar / Mostrar tipo y origen`**, alternador **`Tarjetas` / `Resumen`** (flujo continuo respetando párrafos del PDF con `A- / A / A+`, más opción **`✋ Mover libremente`** para arrastrar uno o varios bloques de texto seleccionados a cualquier coordenada del resumen, redimensionarlos, deshacer con `Ctrl + Z` y restablecer ubicación), tarjetas movibles/redimensionables (con tamaños persistidos) y persistencia completa al recargar o cerrar la app (lista oculta/visible, alcance, vista, metadatos, subgrupo activo, posiciones del resumen y diseño de secciones).

### HU-08: Interoperabilidad bidireccional, identidad por `pdfFingerprint` y ajustes configurables de PDF
- **Historia:** Como usuario de Nodaria (que usa principalmente Chrome y ocasionalmente Firefox), quiero que los resaltados, subrayados y notas hechos en otros programas de PDF sean detectados automáticamente por Nodaria, poder guardar mis marcas directamente en el mismo PDF (o exportar copia según mi navegador/preferencia) sin perder vínculos de nodos al revincular o volver a cargar el libro, y configurar estas preferencias con explicaciones claras.
- **Criterios de aceptación:**
  - **Identidad estable (`pdfFingerprint`):** los bloques `pdf_document` y los nodos conceptuales guardan la huella interna del PDF (`pdfFingerprint` / `sourcePdfFingerprint`), independiente del tamaño del archivo. Si se borra un bloque PDF y se vuelve a cargar el mismo libro (incluso tras editarlo en Edge/Acrobat), los nodos conceptuales huérfanos se reconectan automáticamente.
  - **Revincular sin perder datos:** existe un botón **Revincular archivo** separado de **Eliminar bloque** (el cual pide confirmación explícita) para cambiar o reautorizar el PDF local sin borrar anotaciones ni nodos.
  - **Lectura automática y `/NM` sin duplicados:** al abrir páginas, Nodaria detecta anotaciones estándar incrustadas (`Highlight`, `Underline`, `Squiggly`, `Text`, `FreeText`, `Square`), las convierte a `0..1` y (si la auto-importación está activa) las importa sin duplicados usando `externalUid` (`/NM`).
  - **Guardado directo sobre el PDF (Chrome/Edge) o copia descargable (Firefox/Safari):** en Chrome/Edge, al abrir el PDF con **File System Access API** (0 MB duplicados en IndexedDB), **Guardar en PDF (`Ctrl+S`)** reescribe limpiamente las anotaciones propias (`nodaria-*` vía `/NM`) preservando las de otros lectores. En Firefox/Safari (o si el usuario elige no tocar el original), descarga `<nombre>-nodaria.pdf` con diccionarios ISO 32000 (`/Highlight`, `/Underline`, `/Text`, `/FreeText` **sin borde** con fondo transparente `/C []` o solo fondo de color `/C [r g b]`, `/Outlines` para marcadores, `/QuadPoints`, `/Contents` UTF-16BE).
  - **Panel de Ajustes PDF adaptado al navegador:** desde **⚙ Ajustes PDF** en la barra superior, el usuario ve qué admite su navegador actual y puede configurar con explicaciones sencillas: (1) guardar sobre el archivo original vs descargar copia, (2) auto-importar anotaciones externas vs importar manualmente, y (3) modo híbrido (Nodaria + PDF) vs solo archivo PDF (solo nodos en Nodaria).
  - **Reparación de PDFs dañados o escaneados en el navegador:** si Nodaria detecta un daño estructural en el PDF original (cuando el guardado estándar recurre al respaldo incremental), avisa al usuario y ofrece **`Crear copia reparada`** (o **`Reparar copia`** en la barra del visor). Mediante QPDF WebAssembly cargado bajo demanda (`assets/qpdf/qpdf.{js,wasm}`), reconstruye la tabla interna del PDF con `--object-streams=disable` conservando texto seleccionable (OCR), calidad y anotaciones, crea una copia `<nombre>-reparado.pdf` sin sobrescribir el original y la revincula automáticamente en navegadores compatibles.

### HU-09: Construir una red conceptual interactiva en lienzo infinito vinculada bidireccionalmente al PDF
- **Historia:** Como usuario de Nodaria, quiero crear y editar conceptos directamente sobre un lienzo infinito eligiendo su forma, color y formato visual del texto, personalizar y reacomodar conexiones (trayectoria, estilo de línea, puntas intercambiables y etiquetas arrastrables con formato), navegar con doble clic entre el PDF y el mapa (destacando el origen incluso si se borró el resaltado), sincronizar ediciones entre notas y conceptos, y usar siempre ventanas emergentes con el estilo de Nodaria.
- **Criterios de aceptación:**
  - **Lienzo infinito adaptable al 100%, mano, zoom y viewport persistente:** SVG infinito que llena siempre el 100% del alto y ancho de su sección al redimensionarla, con pan arrastrando el fondo o con `✋ Mover`, zoom con `Ctrl + rueda` o botones, botón **Centrar** y persistencia automática de ubicación/zoom por lección.
  - **Creación, edición WYSIWYG en el lugar (siempre visible), colores, formas y nodos redimensionables:** al crear o editar un concepto aparece un editor compacto flotante fijo en viewport (nunca recortado por los bordes del mapa ni la pantalla) con vista previa real, formato visual de texto (negrita, cursiva, subrayado, color, tamaño), paleta de colores y 6 formas (`redondeado`, `rectángulo`, `cápsula`, `óvalo`, `rombo`, `hexágono`). **Separación clara de campos:** el campo superior modifica únicamente el título visible en el nodo (sin alterar textos libres ni anotaciones del PDF), mientras que el campo inferior corresponde al texto vinculado del PDF y anotaciones. Cada nodo incluye un **control de esquina inferior derecha** para redimensionarlo libremente (`width`/`height` persistidos en `styleJson`), ajustando automáticamente sus puertos y conexiones.
  - **Conexiones reacomodables y personalizables:** arrastrar desde los 4 puertos azules crea una conexión; al seleccionar una conexión aparece una **ventana emergente compacta de formato justo cerca de la conexión** (tipo `curva`/`recta`/`codo`, línea `llena`/`guiones`/`punteada`, puntas en ambos extremos, color e `⇄ Invertir`) y sus **puntas de inicio/fin** y **control central** quedan encima de los nodos para arrastrarlas libremente a otros lados o conceptos (`PATCH /api/edges/:edgeId`).
  - **Etiquetas de relación centradas sobre la conexión y mostrar/ocultar orígenes:** la etiqueta se edita in-place con formato WYSIWYG, se posiciona **centrada exactamente encima de la línea de conexión** y se desliza estrictamente sobre la trayectoria (`labelT`), acompañándola siempre al mover nodos o cambiar la curva. El mapa incluye un botón para **Mostrar / Ocultar orígenes** (`PDF · pág. X`).
  - **Doble clic bidireccional preservando zoom y ubicación, origen fantasma contextual y resaltado de relacionados:** doble clic sobre un resaltado, subrayado, nota o texto libre en el PDF centra su nodo en el mapa si está vinculado, o lleva directamente a esa entrada en la sección *Anotaciones y resaltados* si aún no tiene nodo (la creación de nodos desde una marca existente se hace únicamente con clic derecho); doble clic en un nodo lleva a la página del PDF **manteniendo exactamente el zoom, vista de 1/2 páginas y desplazamiento horizontal actuales** del usuario, resaltando todos los objetos relacionados (incluidos resaltados importados). Si el resaltado original fue borrado, el visor destaca la zona de origen y ofrece volver a resaltar/subrayar con **clic derecho justo en ese lugar**.
  - **Borrado inteligente, duplicados y sincronización:** eliminar un nodo vinculado pregunta en ventana emergente estilo Nodaria si borrar también la marca en el PDF; crear un concepto con nombre repetido ofrece **Ir al existente** o **Crear duplicado**; editar texto en nota, bandeja o nodo sincroniza todos los objetos relacionados.

### HU-10: Tema claro/oscuro, ventanas emergentes estilo Nodaria, barra superior responsive y lenguaje claro
- **Historia:** Como usuario de Nodaria, quiero una interfaz limpia en español neutro y lenguaje sencillo (sin tecnicismos ni nombres de programas externos), con modo claro pergamino y modo oscuro pizarra, ventanas emergentes propias del estilo de Nodaria (sin alertas nativas del navegador) y todas las acciones generales accesibles desde una barra superior responsive.
- **Criterios de aceptación:**
  - Todas las acciones generales (**Lecciones**, **+ Nueva lección**, **+ PDF local**, **+ Video YouTube**, **+ Texto**, **⚙ Ajustes PDF**, **Mostrar mascota** y **Modo oscuro / Modo claro**) se encuentran en la barra superior fija (`topbar`), compactándose en **`☰ Acciones`** en pantallas pequeñas.
  - Todas las confirmaciones, solicitudes de nombre y selecciones de borrado usan el componente modal propio de Nodaria (`NodariaDialogComponent`) adaptado automáticamente al modo claro u oscuro, sin mostrar nunca carteles nativos del navegador (`localhost dice...`).
  - Todos los textos visibles están en **español neutro**, sin jerga técnica ni nombres de navegadores o programas externos, y usando **"anotaciones, resaltados y subrayados"** en lugar de "marcas".
  - El toggle **Modo claro / Modo oscuro** persiste en `localStorage` (`nodaria_theme`) y en `@media print` fuerza fondo blanco y texto oscuro.

---

## 4. Estructura de Carpetas Propuesta

### 4.1 Frontend (Angular)
```text
frontend/src/app/
├── core/
│   ├── models/
│   │   ├── lesson.model.ts
│   │   ├── block.model.ts
│   │   ├── checkpoint.model.ts
│   │   ├── annotation.model.ts
│   │   ├── graph.model.ts
│   │   └── user-preference.model.ts
│   └── services/
│       ├── lesson-api.service.ts
│       ├── annotation-api.service.ts
│       ├── graph-api.service.ts
│       ├── preference-api.service.ts
│       ├── pdf-storage.service.ts
│       ├── pdf-annotation-interop.service.ts
│       ├── theme.service.ts
│       └── mascot.service.ts
├── features/
│   ├── lesson-workspace/
│   │   ├── lesson-workspace.component.ts
│   │   └── lesson-workspace.component.css
│   ├── pdf-viewer/
│   │   ├── pdf-viewer.component.ts
│   │   └── pdf-viewer.component.css
│   ├── concept-graph/
│   │   ├── concept-graph.component.ts
│   │   └── concept-graph.component.css
│   ├── interactive-video/
│   │   ├── youtube.util.ts
│   │   ├── youtube-player.component.ts
│   │   └── checkpoint-modal.component.ts
│   ├── lesson-editor/          # (Paso 4)
│   ├── lesson-viewer/          # (Paso 6: print-options-modal)
│   └── text-annotator/         # (Paso 5: annotatable-text)
├── shared/
│   └── mascot-widget/
│       ├── mascot-widget.component.ts
│       └── mascot-widget.component.css
├── app.component.ts
├── app.component.html
├── app.component.css
└── app.routes.ts
```

### 4.2 Backend (Node.js + Express + TypeScript + Prisma)
```text
backend/src/
├── common/
│   ├── http-error.ts
│   ├── serializers.ts
│   └── validators.ts
├── config/
│   └── env.ts
├── db/
│   ├── database.ts
│   ├── owner.ts
│   ├── prisma.ts
│   └── prisma/
│       ├── schema.prisma
│       ├── seed.ts
│       └── migrations/
├── modules/
│   ├── health/
│   ├── preferences/
│   ├── lessons/
│   ├── blocks/
│   ├── checkpoints/
│   ├── annotations/
│   └── graph/
├── app.ts
└── main.ts
```

---

## 5. Guía Paso a Paso de Construcción y Prueba Incremental

Ejecutá **un paso a la vez**. No avances al siguiente paso hasta haber probado el actual y registrado los ajustes deseados.

### Paso 1: Inicialización del repositorio, entorno y base de datos
1. Creá la estructura base del proyecto (`frontend/` y `backend/`) y configurá `.env` con la conexión a PostgreSQL.
2. Levantá o conectá la instancia de PostgreSQL y verificá conexión limpia.
3. Levantá el servidor del backend y el servidor de desarrollo de Angular para confirmar que ambos compilan y responden.
4. **Qué probar:** conexión exitosa a PostgreSQL, backend respondiendo un `/health` (200 OK) y Angular cargando en el navegador sin errores de consola.
5. **Ajustes:** anotá cualquier cambio de puertos, variables o estructura de carpetas antes del Paso 2.

### Paso 2: Esquema de datos y CRUD base de lecciones y bloques
1. Definí las tablas/modelos para usuario único, `lessons`, `lesson_blocks` (`rich_text` y `video_interactive`) y `video_checkpoints`.
2. Creá los endpoints para crear/listar/consultar una lección con sus bloques y *checkpoints*, agregar/reordenar bloques y crear/listar *checkpoints*.
3. **Qué probar:** con Postman, curl o cliente HTTP, creá una lección, agregá un bloque `rich_text`, un bloque `video_interactive` y un *checkpoint*, y verificá que `GET /lessons/:id` devuelva todo ordenado.
4. **Ajustes:** revisá nombres de campos y validaciones antes de conectar el frontend.

### Paso 2B: Actualización incremental del esquema y API para PDF anotable y Red Conceptual
1. Extendé `lesson_blocks` para soportar `'pdf_document'` (`{ title, fileName, fileKey, totalPages, lastPage }` sin binarios/base64 en BD) y `text_annotations` con `start_offset`/`end_offset` nullable + `page_number`, `rects_json` y `selected_text`.
2. Agregá tablas `concept_nodes` y `concept_edges` y los endpoints `/api/lessons/:lessonId/graph`, `/api/lessons/:lessonId/nodes`, `/api/nodes/:nodeId`, `/api/lessons/:lessonId/edges` y `/api/edges/:edgeId`.
3. **Qué probar:** migración incremental sin borrar tablas previas, creación de bloque `pdf_document`, anotaciones por página con coordenadas `0..1`, creación/conexión de nodos y borrado en cascada / `SET NULL`.

### Paso 3: Visor PDF anotable + Red Conceptual (3A) y Reproductor interactivo de YouTube (3B)
1. **Paso 3A:** implementá el tema claro/oscuro, mascota polilla Nodaria, barra superior de lecciones, `pdf-viewer.component.ts` (ancho completo responsive, 1 o 2 páginas, IndexedDB, selección de texto, estudio de dibujo/figuras, importación y exportación bidireccional ISO 32000 con `pdf-lib`) y `concept-graph.component.ts` debajo del PDF con drag & drop y salto a página.
2. **Paso 3B:** implementá `youtube-player.component.ts` cargando la YouTube IFrame Player API, helper de extracción de `youtubeVideoId`, polling cada 250 ms, `checkpoint-modal.component.ts` y `resolvedCheckpointIds` en memoria para evitar bucles.
3. **Qué probar:** cargá un PDF real (incluyendo marcas externas), probá 1 y 2 páginas, creá anotaciones, exportá el PDF y verificá las marcas en otro visor, creá nodos/aristas y saltá a páginas del PDF; luego probá un video de YouTube con checkpoints sin bucles al retroceder.
4. **Ajustes:** afiná layout responsive, tiempos de polling, estilos y mensajes de error antes del Paso 4.

### Paso 4: Editor de lecciones y captura del segundo actual
1. Implementá `lesson-editor.component.ts` para crear lecciones, agregar bloques `rich_text` y `video_interactive`, reordenarlos y cargar *checkpoints*.
2. Incluí el botón **"Capturar segundo actual"** vinculado al reproductor para obtener `Math.floor(player.getCurrentTime())`.
3. **Qué probar:** creá una lección desde la UI, pegá una URL de YouTube, usá *"Capturar segundo actual"* en dos momentos del video, guardá y recargá la página para confirmar persistencia.
4. **Ajustes:** mejorá usabilidad de formularios y validaciones de campos vacíos.

### Paso 5: Texto anotable (resaltar, subrayar y notas por *offsets*)
1. Implementá `annotatable-text.component.ts` para capturar selecciones (`window.getSelection()`), calcular `start_offset` y `end_offset` sobre el texto base, persistir en backend y renderizar marcas (`highlight`, `underline`, `note`).
2. Permití ver/editar notas y eliminar anotaciones.
3. **Qué probar:** seleccioná palabras y frases en un bloque `rich_text`, aplicá resaltado, subrayado y nota, recargá el navegador y comprobá que los rangos caigan exactamente donde correspondía.
4. **Ajustes:** ajustá comportamiento ante selecciones parciales, espacios o edición/eliminación de notas.

### Paso 6: Impresión y exportación a PDF con o sin marcas (`@media print`)
1. Creá `print-options-modal.component.ts` y las reglas `@media print` en `app.component.css` / `lesson-viewer.component.css`.
2. Configurá las variantes: versión con marcas/notas, versión solo resaltados/subrayados y versión limpia, más tarjeta de referencia para videos y prevención de cortes de bloque.
3. **Qué probar:** abrí la vista previa de impresión / *"Guardar como PDF"* en el navegador en los distintos modos y verificá que desaparezcan menús/controles y que se respeten marcas y saltos de página.
4. **Ajustes:** ajustá márgenes, tamaños de fuente y espaciados en impresión.

### Paso 7: Mascota motivadora silenciable y cierre del MVP
1. Implementá `mascot.service.ts` y `mascot-widget.component.ts` con eventos simples (`checkpoint_answered`, `annotation_created`, `lesson_loaded`) y controles de **Activa / Silenciada / Oculta** persistidos en `localStorage` y backend.
2. Realizá una pasada integral de extremo a extremo sobre las historias HU-01 a HU-06.
3. **Qué probar:** dispará eventos de estudio, verificá mensajes motivadores breves, probá silenciar y ocultar, recargá la página y confirmá que el estado persista.
4. **Ajustes:** dejá lista la lista de cambios y mejoras para el próximo archivo de documentación (`02-nodaria-database-and-api.md`).