# Nodaria — MVP Core (Fase 1): Testing, QA, Variables de Entorno y Despliegue ($0)

## 1. Propósito del Documento
Este documento cierra la especificación del **MVP Core (Fase 1)** de **Nodaria** con:
- Checklist de pruebas funcionales de extremo a extremo (HU-01 a HU-06).
- Casos borde y errores esperados que la IA de código y el desarrollador deben validar.
- Plantillas de variables de entorno (`.env.example`) para backend y frontend.
- Pasos para desplegar el MVP en infraestructura gratuita ($0/mes).

---

## 2. Checklist de Pruebas Funcionales (E2E Manual)

### 2.1 Lecciones y Bloques (HU-01)
- [ ] Crear una lección con `title`, `bookTitle`, `chapterOrder` y `description`.
- [ ] Agregar un bloque `rich_text` y un bloque `video_interactive` (con URL `watch?v=`, `youtu.be/` y ID directo).
- [ ] Reordenar las secciones de la lección (arrastrando desde `⋮⋮` o usando `← / →`), colocar dos secciones lado a lado (`50%` / `50%` o redimensionando el borde derecho e inferior), recargar la página (`F5`) y confirmar que el orden y tamaños persisten; comprobar que **`Restablecer diseño`** vuelve a la vista estándar.
- [ ] Cambiar el nombre de una sección PDF, video, texto y del mapa de conceptos (doble clic sobre el nombre o botón `✎`), probar **`⛶ Pantalla completa`** en cada sección verificando que vuelve a su ubicación/tamaño previos al salir (o con `Esc`), recargar la página (`F5`) y verificar que los nuevos nombres y el diseño se conservan.
- [ ] Eliminar una lección de prueba y confirmar que sus bloques, *checkpoints* y anotaciones se borran en cascada sin errores.

### 2.2 Reproductor de YouTube y Pausas (HU-02 y HU-03)
- [ ] Usar **"Capturar segundo actual"** en el editor mientras el video reproduce o está pausado y verificar que toma el segundo entero correcto (`Math.floor(getCurrentTime())`).
- [ ] Crear un *checkpoint* `multiple_choice` y uno `text_input` en el mismo video.
- [ ] Reproducir desde el inicio y confirmar que el video se pausa automáticamente al llegar al `timestampSec` del primer *checkpoint*.
- [ ] Responder correctamente e incorrectamente un *multiple_choice* y verificar el feedback + explicación.
- [ ] Pulsar **Continuar** y comprobar que el video reanuda su reproducción.
- [ ] Retroceder la barra de progreso por detrás de un *checkpoint* ya resuelto y confirmar que **no vuelve a pausarse en bucle**.
- [ ] Usar el botón **"Repasar pregunta"** en la lista de *checkpoints* y verificar que abre el modal manualmente.

### 2.3 Texto Anotable por *Offsets* (HU-04)
- [ ] Seleccionar una palabra y una frase dentro de un bloque `rich_text` y aplicar **Resaltar**.
- [ ] Aplicar **Subrayar** y **Nota** (con texto de nota).
- [ ] Recargar la página (`F5`) y comprobar que todas las marcas caen exactamente sobre las mismas palabras (`startOffset` / `endOffset`).
- [ ] Editar el texto de una nota y eliminar una anotación; recargar para confirmar persistencia.

### 2.4 Impresión y Exportación a PDF (HU-05)
- [ ] Abrir **Imprimir / PDF** con `includeMarks = true` e `includeNotes = true`: verificar resaltados visibles, subrayados, notas, ocultamiento de menús/iframe/mascota y tarjeta `.print-video-card` con URL.
- [ ] Imprimir / Guardar como PDF con `includeMarks = false` e `includeNotes = false`: confirmar versión limpia sin resaltados ni notas.
- [ ] Probar `includeMarks = true` e `includeNotes = false`.
- [ ] Verificar que los bloques no se corten bruscamente entre páginas A4.

### 2.5 Mascota Motivadora Silenciable (HU-06)
- [ ] En modo `active`, confirmar que la mascota polilla Nodaria muestra mensajes breves y se anima (`Nodaria.gif`) al cargar lección, vincular PDF, guardar una nota/nodo o responder una pausa.
- [ ] Cambiar a `muted` y verificar que pasa a imagen estática (`mascot-nodaria.png`) sin mensajes emergentes ni animaciones.
- [ ] Cambiar a `hidden` y verificar que desaparece y se puede volver a mostrar desde el botón en la barra superior.
- [ ] Recargar la página (`F5`) y confirmar que `mascotMode` persiste en `localStorage` y en la base de datos.

### 2.6 Visor de PDF Anotable e Interoperabilidad Externa (HU-07 y HU-08)
- [ ] Agregar un bloque `pdf_document` con un PDF local pesado (ej. ~86.8 MB) y comprobar que se guarda en IndexedDB y PostgreSQL recibe solo metadatos (`fileKey`, `totalPages`, `lastPage`).
- [ ] Verificar que el visor ocupa todo el ancho disponible, se adapta al redimensionar la ventana y alterna correctamente entre **1 página** y **2 páginas**.
- [ ] Navegar a la página `49`, recargar (`F5`) y confirmar que reabre automáticamente en la página `49`.
- [ ] Crear resaltado, subrayado y nota en modo **Texto** y un recuadro sobre un diagrama en modo **Caja / Diagrama**; cambiar el zoom y comprobar que los recuadros permanecen alineados.
- [ ] **Interoperabilidad externa → Nodaria:** abrir un PDF previamente resaltado/anotado en Acrobat, Edge, Chrome o Preview; con auto-importación activa confirmar que Nodaria importa esas marcas sin duplicarlas (`externalUid`), y con auto-importación desactivada confirmar que las muestra con borde punteado y permite importarlas manualmente.
- [ ] **Interoperabilidad Nodaria → otros visores:** en **Chrome/Edge**, pulsar **Guardar en PDF (`Ctrl+S`)** y verificar que las marcas se escriben sobre el mismo archivo en disco (y al editar/borrar una marca y volver a guardar, no se duplican gracias a `/NM`). En **Firefox** (o en modo copia), verificar que **Exportar copia PDF** descarga `<nombre>-nodaria.pdf` legible en Edge/Chrome/Acrobat con tildes intactas.
- [ ] **Revinculación y reconexión por `pdfFingerprint`:** probar **Revincular archivo** confirmando que no borra notas ni nodos; probar eliminar el bloque PDF y volver a agregar el mismo libro confirmando que los nodos conceptuales previos se reconectan automáticamente al nuevo bloque y vuelven a saltar a su `sourcePageNumber`.
- [ ] **Ajustes PDF (`⚙ Ajustes PDF`):** abrir el modal desde la barra superior en Chrome y en Firefox, verificar el aviso específico del navegador detectado y probar las 3 opciones (escritura directa vs copia, auto-importación vs manual, híbrido vs solo PDF).
- [ ] **Zoom editable, PDF completo en vertical, scroll horizontal y preferencias persistentes:** escribir un porcentaje de zoom (ej. `180` + `Enter`), confirmar que NO hay scroll vertical interno (se ve la página completa) y solo scroll horizontal si supera el ancho; eliminar la sección PDF, volver a agregar el mismo archivo y comprobar que recupera `lastPage`, zoom y vista de 1/2 páginas.
- [ ] **Anotaciones superpuestas, subrayados multicolor, borrado visual real de marcas externas y texto extraído:** combinar resaltados y subrayados de distintos colores sobre el mismo texto; comprobar que los resaltados importados muestran su texto citado en la lista y no se convierten en tarjetas de nota; eliminar una marca importada de otro lector y comprobar que desaparece visualmente del PDF al instante (sin remanentes ni *Integrar a Nodaria*) y se elimina al guardar en PDF; al eliminar una marca vinculada a un concepto, verificar el modal estilo Nodaria.
- [ ] **Notas desacopladas vs. Texto libre redimensionable y con color de fondo (WYSIWYG in-place):** crear una nota sobre un texto y arrastrarla hacia un costado verificando que el resaltado permanece fijo y solo aparece una línea punteada sutil al seleccionarla; comprobar que todos los textos libres que ya traía el PDF se muestran como **`Texto libre`** (etiqueta unificada, distinta de subgrupos `📁`), se pueden **redimensionar** arrastrando su esquina inferior derecha y con **`A−` / `A+`**, se les puede aplicar un **color de fondo** (o volver a `Sin fondo`) y que tamaño y fondo **permanecen guardados tras recargar (`F5`)**.
- [ ] **Selección simple, por recuadro arrastrando, múltiple (`Shift` / `Ctrl`), doble clic al PDF y subgrupos masivos:** en *Anotaciones y resaltados* (Tarjetas, Resumen y Ubicación libre), verificar que un clic solo selecciona (sin saltar al PDF) y que al hacer clic en otro resaltado del PDF o en un nodo del mapa **solo queda destacada la última anotación seleccionada**; arrastrar dibujando un **recuadro de selección** desde espacio libre en *Anotaciones y resaltados* y también en el **PDF** usando **`⬚ Seleccionar`** para marcar varias anotaciones a la vez (y poder moverlas, agruparlas con clic derecho o borrarlas juntas con `Supr`); comprobar también **`Shift + clic`**, **`Ctrl + clic`** y **doble clic** al origen en el PDF.
- [ ] **Extracción fiel del texto resaltado y carga progresiva en `Todo el PDF`:** comprobar que en resaltados parciales (ej. `"searching for a person in the phone book"`) la anotación muestra únicamente el texto resaltado y no la línea entera; al pulsar **`Todo el PDF`** o **`Sector`**, verificar que aparece la **barra de progreso** analizando las páginas restantes, que aparecen todos los textos libres/resaltados del libro y que la lista carga por lotes (`Cargar más anotaciones`).
- [ ] **Origen fantasma contextual y salto desde nodos preservando zoom y ubicación:** hacer doble clic en un concepto con un zoom personalizado y desplazamiento en el PDF y confirmar que **se mantienen el zoom, la vista de 1/2 páginas y la ubicación horizontal**; eliminar solo el resaltado, volver a hacer doble clic en el concepto y hacer **clic derecho sobre la zona destacada** para volver a resaltar o subrayar.
- [ ] **Orden exacto del PDF, vista Resumen continua y ubicación libre sin superposiciones ni huecos, ocultar tipo/origen y persistencia total al recargar:** comprobar que las anotaciones aparecen en el mismo orden del PDF; probar **`Ocultar tipo y origen`**, **`Ocultar lista`**, vista **`Resumen`** (`A- / A / A+`), activar **`✋ Mover libremente`** verificando que no queden huecos vacíos ni notas/textos libres ocultos detrás de resaltados o subrayados (incluso al cambiar de filtro, alcance o tamaño de letra), arrastrar textos individuales y selecciones múltiples a cualquier ubicación y cambiar su tamaño (verificando `Ctrl + Z`, **`Restablecer ubicación`** y persistencia tras recargar `F5`), además de confirmar que se conservan la lección activa, el orden/tamaño de secciones, orígenes en nodos y tamaños de tarjetas.
- [ ] **Dimensión redimensionable de anotaciones con scroll, botón `⇕ Ver todo completo` y persistencia:** arrastrar la barra inferior de *Anotaciones y resaltados* hacia arriba para achicar el sector y confirmar que aparece scroll interno; achicar también una tarjeta o un bloque en *Ubicación libre* verificando el scroll interno; recargar (`F5`) confirmando que se conservan todas las dimensiones; pulsar **`⇕ Ver todo completo`** (o **`⇕ Ajustar tamaño para ver todo`** por clic derecho) y verificar que vuelve a mostrar todo completo.
- [ ] **Todas las ventanas emergentes siempre completas en pantalla:** abrir menús contextuales (clic derecho cerca del borde inferior o derecho de la pantalla en el PDF, en anotaciones y en el mapa de conceptos), barra flotante de selección, editor de conceptos, editor de formato de conexiones, lista de lecciones y modales, verificando que **nunca queden opciones ocultas ni cortadas fuera de la pantalla**.
- [ ] **Bandeja con alcance, agrupación dinámica por Tipo y color y subgrupos automáticos:** filtrar por *Todo el PDF* y por *Sector*, probar **`Tipo y color`** comprobando que solo muestra las combinaciones existentes en ese momento (ej. *Resaltado amarillo*, *Resaltado verde*, *Subrayado azul*, *Nota amarilla*, *Texto libre*) y que se actualiza al instante al agregar o borrar marcas; probar **`⚡ Crear subgrupos por tipo y color`** para crear subgrupos propios en un clic.
- [ ] **Buscador de texto en el PDF (`🔍 Buscar` / `Ctrl + F`) y doble clic en textos libres:** abrir el buscador con `Ctrl + F` o el botón **`🔍 Buscar`**, escribir una palabra o frase de varias palabras, verificar que muestra el contador de coincidencias, salta automáticamente a la primera coincidencia resaltándola sobre el PDF, navega con `▲ / ▼` (`Enter` / `Shift + Enter`) y respeta `Aa`; comprobar además que hacer **doble clic sobre cualquier parte de un texto libre** reacciona de inmediato (lleva a su concepto o a *Anotaciones y resaltados*).
- [ ] **Marcadores PDF interactivos, redimensionables, ordenados, arrastrables y compatibles con otros lectores:** abrir un PDF con marcadores comprobando que se muestran por defecto a la izquierda, probar cambiar el **ancho del panel** arrastrando su borde, cambiar el **tamaño de letra (`A−` / `A+`)**, ocultarlos/mostrarlos y mover el panel a derecha, arriba y abajo; seleccionar texto en el PDF y pulsar **`📑 Marcador`** (o `+ Nuevo`) verificando que el texto seleccionado aparece prellenado, que el nuevo marcador se inserta en el orden exacto del PDF y hace su **parpadeo estilo respiración** en la lista; arrastrar un marcador a otra posición o dentro de otro capítulo, guardar el PDF y verificar en otro lector de PDF que el nuevo marcador y orden aparecen correctamente.
- [ ] **Textos libres exportados sin borde:** guardar un texto libre sin color de fondo y otro con color de fondo en el PDF, abrir el archivo en otro lector de PDF y confirmar que ninguno tiene rectángulo de borde (el primero es totalmente transparente y el segundo solo muestra su color de fondo).
- [ ] **Notas redimensionables en PDF y videos:** arrastrar la esquina inferior derecha de una nota en el PDF y sobre un video comprobando que cambia de tamaño, muestra scroll si el texto excede el espacio y mantiene su dimensión al recargar.
- [ ] **Videos interactivos avanzados (edición de preguntas, nodos con subtítulos, notas/textos libres arrastrables y bandeja inferior):** editar una pausa existente cambiando texto y `mm:ss`; pulsar **`+ Nodo en mm:ss`** verificando la sugerencia desde subtítulos (cuando el video tiene) y el origen `Video · mm:ss` en el mapa; crear notas y textos libres con tiempo de inicio automático y duración modificable, arrastrarlos y redimensionarlos sobre el video, y probar la bandeja inferior (*Resumen/Tarjetas*, subgrupos, selección por recuadro, clic derecho, doble clic al segundo exacto y `↶ Deshacer` desplegable).
- [ ] **Visibilidad exacta inicio → fin en videos y relaciones directas con prioridad (`PDF → Nodo → Video → Nota → Texto libre`):** crear una nota y un texto libre sobre el video con inicio y fin (ej. `00:05` a `00:12`), reproducir y verificar que **aparecen en `00:05` y desaparecen al llegar a `00:12`**; crear una relación PDF ↔ Video sin marcar la casilla de nodo y confirmar que **no se crea ningún nodo**; probar relacionar varios elementos (PDF, nodo, video, nota, texto libre) verificando que el **doble clic respeta la prioridad `PDF → Nodo → Video → Nota → Texto libre`** y que **clic derecho → `Ir a relación`** permite elegir cualquier destino o quitar la relación.
- [ ] **Fase 1 Local-First, modo solo local ($0), sincronización agrupada y respaldo portátil:** abrir **`⚙ Ajustes` → `Almacenamiento y sincronización`** (o pulsar la píldora de estado en la barra superior); probar editar/mover varios nodos o anotaciones seguidas y verificar que se agrupan en segundo plano (`Pendiente (N)` → `Guardado`); cambiar a **Elegir manualmente qué lecciones sincronizar** y marcar/desmarcar lecciones; cambiar a **Solo en este equipo (sin conexión remota)** y comprobar que se pueden crear lecciones, anotaciones y conceptos aun sin servidor; probar **Exportar respaldo completo** e **Importar respaldo**.
- [ ] **Deshacer de a uno, por lista desplegable (acción puntual) o todos juntos en todas las secciones:** realizar varios cambios en el **PDF / anotaciones**, en el **mapa de conceptos**, en las **pausas de video** y en el **diseño/nombres de secciones de la lección**; confirmar que pulsar **`↶ Deshacer`** (o `Ctrl + Z`) deshace de a uno, que desplegar **`▾`** muestra la lista detallada de acciones para **elegir exactamente cuál deshacer** y que **`↶ Deshacer todos`** revierte todas las acciones de esa sección; en el PDF, confirmar además que al guardar con **`Guardar en PDF`** el historial del PDF se limpia.
- [ ] **Reparación de PDF dañado (`Crear copia reparada` / `Reparar copia`):** abrir un PDF escaneado con daños estructurales, guardar un resaltado, verificar que aparece el aviso de reparación, pulsar **`Crear copia reparada`** y comprobar que el archivo `*-reparado.pdf` conserva el texto seleccionable, las anotaciones y se abre/edita/guarda sin avisos de corrupción en otros lectores de PDF.

### 2.7 Red Conceptual Interactiva en Lienzo Infinito y Sincronización Bidireccional (HU-09)
- [ ] Confirmar que el panel de **Red Conceptual** llena **siempre el 100% del alto y ancho** de su sección al agrandarla o achicarla, con **lienzo infinito**, pan con la mano, zoom (`Ctrl + rueda`), botón **Centrar**, botón **Ocultar / Mostrar orígenes** (`PDF · pág. X`) y **persistencia de ubicación/zoom** al recargar.
- [ ] **Creación/edición WYSIWYG siempre visible, separación título/PDF, formas, colores y redimensionado de nodos:** crear o editar un concepto cerca de cualquier borde del mapa confirmando que la ventana editora queda **completamente a la vista** sin recortarse; cambiar únicamente el campo superior (**Texto del nodo**) y verificar que **NO** modifica el texto libre en el PDF ni las anotaciones (solo el campo inferior actualiza el texto vinculado); probar las 6 formas, colores y el redimensionado desde la esquina inferior derecha.
- [ ] **Conexiones reacomodables, popover cercano y etiqueta centrada sobre la línea:** conectar dos conceptos desde los puertos, verificar que el popover de formato aparece **cerca de la conexión**, arrastrar sus puntas de inicio/fin a otro lado del mismo nodo o a otro nodo, arrastrar el rombo central para curvarla, y comprobar que la etiqueta editada in-place aparece **centrada exactamente encima de la línea**, solo se desliza sobre la conexión y la acompaña siempre al mover nodos.
- [ ] **Clic derecho, `Delete`, borrado inteligente y duplicados:** probar menús contextuales, borrado con `Delete`/`Supr` (eligiendo en modal Nodaria si borrar también la marca PDF vinculada) y detección de duplicados (**Ir al existente** / **Crear duplicado**).
- [ ] **Doble clic bidireccional, objetos relacionados y sincronización:** probar doble clic sobre un resaltado/subrayado/nota/texto libre **con** nodo (lleva al nodo en el mapa) y **sin** nodo (lleva a la sección *Anotaciones y resaltados* sin abrir creación de nodo; crear nodo solo con clic derecho); probar doble clic en nodo hacia el PDF confirmando el resaltado de todos los objetos relacionados y la sincronización automática de texto entre Nota, Bandeja y Concepto.

### 2.8 Barra Superior Unificada, Lenguaje de UI y Tema Claro/Oscuro (HU-10)
- [ ] Verificar que **Lecciones**, **+ Nueva lección**, **+ PDF local**, **+ Video YouTube**, **+ Texto**, **⚙ Ajustes PDF** y **Modo oscuro / Modo claro** están todos en la barra superior fija y colapsan limpiamente bajo **`☰ Acciones`** al reducir el ancho de la ventana.
- [ ] Revisar que todos los textos visibles (incluyendo **⚙ Ajustes PDF**, avisos de la mascota y mensajes de error) estén en **español neutro**, sin jerga técnica, sin nombres de navegadores o programas externos y hablando de **"anotaciones y resaltados"**.
- [ ] Alternar **Modo oscuro / Modo claro**, recargar (`F5`) y verificar persistencia en `localStorage` (`nodaria_theme`).
- [ ] Abrir vista previa de impresión estando en modo oscuro y confirmar que `@media print` imprime con fondo blanco y texto oscuro.

---

## 3. Casos Borde y Manejo de Errores

| Escenario | Comportamiento esperado |
| :--- | :--- |
| Video de YouTube con inserción deshabilitada (error `101` / `150`) | Mostrar tarjeta de aviso clara con enlace directo a YouTube sin romper la lección. |
| URL de YouTube inválida en el editor | Mostrar error de validación en el formulario y no guardar el bloque. |
| Selección vacía o solo espacios en `rich_text` | Ignorar la selección y no abrir la barra flotante de anotación. |
| Selección cruzada fuera del contenedor `rich_text` | Ignorar o limitar al bloque actual sin romper `startOffset`/`endOffset`. |
| Dos *checkpoints* muy cercanos (ej. 10s y 11s) | Pausar en el primero; solo evaluar el segundo después de resolver y continuar el primero. |
| Falla temporal de red al enviar intento de *checkpoint* | Mostrar aviso discreto pero permitir pulsar **Continuar** para no bloquear el estudio. |
| Dos lecciones con el mismo título | Generar `slug` único agregando sufijo (ej. `-2` o fragmento aleatorio) sin error `500`. |
| PDF pesado (~86 MB) en otro navegador o caché limpia | Mostrar tarjeta de revinculación local; al re-seleccionar el PDF se recuperan todas las anotaciones y nodos desde PostgreSQL por `fileKey`. |
| PDF con marcas creadas en Acrobat/Edge ya importadas | Evitar duplicación comparando página y rectángulo aproximado; no volver a importar ni superponer marcas repetidas. |
| Exportación de PDF con notas en español (tildes/eñes) o páginas rotadas | Codificar `/Contents` en UTF-16BE (`PDFHexString.fromText`) y respetar rotación de página (`0/90/180/270`) al convertir `0..1` a coordenadas PDF. |

---

## 4. Variables de Entorno (`.env.example`)

### 4.1 Backend (`backend/.env.example`)
```env
PORT=3000
NODE_ENV=development
DATABASE_URL="postgresql://USUARIO:PASSWORD@HOST:5432/nodaria?sslmode=require"
CORS_ORIGIN="http://localhost:4200"

```

### 4.2 Frontend (`frontend/src/environments/`)
```ts
export const environment = {
  production: false,
  apiUrl: 'http://localhost:3000/api'
};
```
En producción (`environment.prod.ts`), `apiUrl` apunta a la URL pública del backend desplegado (ej. `[https://nodaria-api.onrender.com/api](https://nodaria-api.onrender.com/api)`).

---

## 5. Despliegue en Infraestructura Gratuita ($0/mes)

1. **Base de datos — PostgreSQL (Neon o Supabase):**
   - Crear proyecto gratuito y copiar el `DATABASE_URL`.
   - Ejecutar migraciones (`prisma migrate deploy` o script SQL) y el `seed` del usuario único.
2. **Backend — Node.js / NestJS o Express (Render):**
   - Conectar el repositorio (carpeta `backend/`).
   - Configurar variables de entorno (`DATABASE_URL`, `CORS_ORIGIN`, `PORT`).
   - Build command: `npm install && npx prisma generate && npm run build`.
   - Start command: `npm run start:prod` (o `node dist/main.js`).
   - Verificar `https://<tu-backend>/api/health` → `{ "status": "ok" }`.
3. **Frontend — Angular (Vercel o Cloudflare Pages):**
   - Conectar el repositorio (carpeta `frontend/`).
   - Actualizar `environment.prod.ts` con la URL real del backend.
   - Build command: `npm run build`.
   - Output directory: `dist/<nombre-proyecto>/browser`.
   - Actualizar `CORS_ORIGIN` en el backend con el dominio final del frontend.

---

## 6. Criterio de Cierre del MVP (Definition of Done)
El MVP Core de **Nodaria** se considera terminado cuando:
1. Todas las historias HU-01 a HU-06 pasan el checklist de la Sección 2 en local y en producción.
2. No hay errores críticos en la consola del navegador ni en los logs del backend.
3. El repositorio cuenta con un `README.md` claro explicando el objetivo de **Nodaria**, las decisiones técnicas (YouTube IFrame API, anotaciones por *offsets*, `@media print`) y capturas/demo para el portfolio.