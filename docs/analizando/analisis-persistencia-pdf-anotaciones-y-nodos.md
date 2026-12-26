# Análisis de Arquitectura: Persistencia de PDFs, Anotaciones Externas y Nodos Conceptuales

> **Propósito:** documento de análisis para comparar cómo funciona hoy Nodaria con archivos PDF (como libros de ~86.8 MB), por qué ocurrió la desvinculación al eliminar y volver a subir el PDF, y cuáles son las alternativas posibles con sus pros y contras antes de modificar código.

---

## 1. Cómo funciona Nodaria hoy

Actualmente la información de un bloque `pdf_document` está repartida en **dos lugares distintos**:

1. **En el navegador (IndexedDB):**
   - Se guarda el archivo binario `.pdf` completo indexado por un `fileKey` generado con `nombre + tamaño` (ej. `local://grokking_algorithms.pdf-91016396`).
   - El binario **nunca** se envía a PostgreSQL.
2. **En PostgreSQL:**
   - `lesson_blocks`: guarda el bloque (`id`, `lesson_id`, `content_json = { title, fileName, fileKey, totalPages, lastPage }`).
   - `text_annotations`: guarda las marcas hechas en Nodaria ligadas al **`block_id`** (`ON DELETE CASCADE`).
   - `concept_nodes`: guarda los nodos ligados a `lesson_id` (`ON DELETE CASCADE`), con referencias opcionales a `source_block_id` (`ON DELETE SET NULL`), `source_annotation_id` (`ON DELETE SET NULL`) y `source_page_number`.

### Qué pasó exactamente cuando eliminaste el PDF y lo volviste a enlazar
1. Al pulsar **Eliminar bloque**, PostgreSQL ejecutó `DELETE FROM lesson_blocks WHERE id = <viejo>`:
   - Las anotaciones en `text_annotations` de ese bloque se eliminaron por `ON DELETE CASCADE`.
   - Los nodos en `concept_nodes` **sobrevivieron** gracias a `ON DELETE SET NULL`, conservando `label`, `summary`, `posX`, `posY` y `sourcePageNumber`, pero sus punteros `sourceBlockId` y `sourceAnnotationId` pasaron a `NULL`.
2. Al agregar nuevamente el PDF con **+ PDF local**:
   - Se creó un **bloque nuevo** con otro `id` (ej. `block_id = 5` en lugar del `2` anterior).
   - No tenía anotaciones en PostgreSQL (las anteriores pertenecían al bloque borrado) y el archivo `.pdf` original en tu disco tampoco tenía las marcas de Nodaria (porque Nodaria solo las escribe al pulsar **Exportar PDF**).
   - Además, como `fileKey` hoy incluye `file.size`, **si editás el PDF en otro programa (Edge/Acrobat) y lo guardás, su tamaño en bytes cambia**, por lo que `fileKey` también cambia.

### Cómo funciona hoy la interoperabilidad con otros visores
- **Otros programas → Nodaria:** al renderizar una página, `pdfjs-dist` lee `page.getAnnotations()` y **muestra automáticamente** las marcas incrustadas en el PDF (con borde punteado), pero para editarlas o vincularlas a nodos hoy requiere pulsar **Importar a Nodaria** / **Importar marcas PDF** (para copiarlas a PostgreSQL).
- **Nodaria → Otros programas:** las marcas creadas en Nodaria se guardan solo en PostgreSQL; para verlas en Edge, Acrobat o Chrome hay que pulsar **Exportar PDF**, lo que genera una descarga nueva (`*-nodaria.pdf`) en lugar de actualizar el archivo original.

---

## 2. Dos realidades técnicas clave sobre PDFs y navegadores

Antes de elegir alternativa conviene tener claras dos reglas del ecosistema web/PDF:

1. **¿Los otros lectores guardan las marcas dentro del mismo `.pdf`?**
   - **Sí.** Adobe Acrobat, Microsoft Edge, Foxit, Preview (macOS) y Okular escriben resaltados, subrayados y comentarios directamente dentro del archivo `.pdf` usando diccionarios estándar ISO 32000 (`/Highlight`, `/Underline`, `/Text`, `/QuadPoints`, `/Contents`, `/NM`).
   - En cambio, **los nodos conceptuales y aristas (`posX`, `posY`, `relationLabel`) NO forman parte del estándar PDF**: tu intuición es correcta, los nodos deben seguir viviendo en PostgreSQL, no dentro del PDF.

2. **¿Puede una app web (Angular) modificar el mismo archivo `.pdf` en tu disco?**
   - Con `<input type="file">` tradicional: **no**. El navegador solo entrega una copia de lectura; para guardar hay que descargar un archivo nuevo.
   - Con **File System Access API** (`window.showOpenFilePicker()` + `createWritable()`): **sí, en Chrome, Edge, Brave y Opera de escritorio**. El usuario elige el archivo una vez, el navegador guarda el *handle* (puntero al archivo en disco, pesa bytes y no duplica los 86.8 MB en IndexedDB) y Nodaria puede **leer y guardar directamente sobre el mismo `.pdf` en tu disco**.
   - **Limitaciones a tener en cuenta:**
     - En Firefox, Safari y celulares no existe escritura directa sobre el archivo original (habría que mantener **Exportar PDF** como respaldo).
     - Por seguridad del navegador, tras cerrar y reabrir el navegador pide **1 clic de confirmación** ("Permitir acceso al archivo") para volver a leer/escribir.
     - Reescribir un PDF de **86.8 MB** completo con `pdf-lib` tarda ~1 a 3 segundos y usa memoria RAM temporal (~250–350 MB), por lo que **no conviene reescribir el archivo entero en cada clic**, sino guardar con un botón **Guardar en PDF (`Ctrl+S`)**, auto-guardado diferido, o guardado incremental.

---

## 3. Alternativas posibles: Pros y Contras

### Alternativa 1 — Guardar las marcas directamente en el mismo `.pdf` (PDF como fuente de verdad de marcas + PostgreSQL para nodos)

**Cómo funcionaría:**
- Nodaria abre tu PDF desde disco con **File System Access API** (Chrome/Edge) sin duplicarlo en IndexedDB.
- **Al abrir el PDF**, Nodaria lee y renderiza automáticamente todas las marcas incrustadas en el archivo (tanto las hechas en Edge/Acrobat como las hechas en Nodaria) **sin paso manual de importación**.
- Cuando resaltás, subrayás o agregás una nota en Nodaria, se marca en pantalla al instante y se guarda **en el mismo `.pdf`** (con `Ctrl+S` / botón "Guardar cambios en el PDF" o auto-guardado cada X segundos). Cada anotación lleva un identificador único estándar ISO 32000 (`/NM`, ej. `nodaria-<uuid>`).
- **PostgreSQL** guarda solo:
  - Lecciones y bloques (`pdfFingerprint` interno del PDF, `fileName`, `lastPage`).
  - **Nodos conceptuales y aristas**, apuntando a `(pdfFingerprint, pageNumber, pdfAnnotationUid)` en lugar de depender de un `block_id` frágil.

**Pros:**
- **Interoperabilidad real y transparente:** marcás en Edge o Acrobat → abrís Nodaria y ya está ahí; marcás en Nodaria → abrís en Edge o Acrobat y ya está ahí, siempre en el **mismo archivo**.
- **Sobrevive a borrar y volver a abrir el PDF:** si quitás el PDF de Nodaria y lo volvés a abrir, tus marcas siguen intactas porque viven en el propio PDF, y los nodos se reconectan por `pdfFingerprint` + `pageNumber` + `/NM`.
- **Cero duplicación de espacio en el navegador:** no copia 86.8 MB dentro de IndexedDB.

**Contras:**
- **Dependencia de navegador Chromium de escritorio** (Chrome/Edge) para sobrescribir el archivo original; en Firefox/Safari/móvil solo puede descargar una copia.
- **Costo de guardado en PDFs pesados (86.8 MB):** `pdf-lib` reescribe el archivo completo en memoria al guardar (tarda 1–3 s y requiere cuidado para no corromper el archivo si se cierra la pestaña a mitad de escritura — aunque `createWritable()` escribe en un archivo temporal atómico antes de reemplazar).
- **Sin vista previa de marcas si el PDF no está vinculado:** si entrás a Nodaria desde otra PC sin el archivo PDF, no ves el listado de tus resaltados/notas (solo los nodos conceptuales que están en PostgreSQL).
- **Permiso por sesión:** al cerrar y reabrir el navegador, Chrome/Edge pide confirmar 1 clic de permiso para leer/escribir el archivo en disco.

---

### Alternativa 2 — PostgreSQL como fuente principal + Identidad estable por `pdfFingerprint` (mejora de lo actual)

**Cómo funcionaría:**
- Las anotaciones siguen guardándose en **PostgreSQL** de forma instantánea (milisegundos, sin tocar el archivo de 86.8 MB en cada marca).
- **Cambio clave respecto a hoy:** se agrega un identificador estable del documento basado en el **fingerprint interno del PDF** (`pdfDoc.fingerprints[0]`, que es independiente del `file.size` y del `block_id`).
  - Se separa **"Desvincular archivo / cambiar PDF"** de **"Eliminar bloque y sus datos"**.
  - Si borrás el bloque y volvés a cargar el mismo libro, Nodaria detecta el mismo `pdfFingerprint` y ofrece **reconectar automáticamente** anotaciones y nodos existentes (en lugar de perderlos).
- **Al abrir un PDF:** Nodaria detecta automáticamente las marcas externas hechas en otros programas y puede sincronizarlas automáticamente a PostgreSQL al abrir (sin apretar botones manuales si el usuario activa "Auto-importar marcas del PDF").
- **Para llevar marcas a otros visores:** se usa **Exportar PDF** (o, si el usuario está en Chrome/Edge, guardar una copia actualizada).

**Pros:**
- **Instantáneo con PDFs gigantes (86.8 MB+):** crear, editar o borrar una nota tarda ~20 ms (solo viajan unos bytes a PostgreSQL).
- **Funciona igual en todos los navegadores** (Chrome, Edge, Firefox, Safari) y en cualquier dispositivo desplegado en Vercel/Render (\$0).
- **Tus notas y resaltados son consultables y buscables en PostgreSQL** incluso sin tener el PDF de 86.8 MB abierto (útil a futuro para buscador global, resúmenes o impresión).
- **Cero riesgo de modificar accidentalmente tu archivo PDF original** en disco.

**Contras:**
- **No es sincronización en vivo hacia afuera:** si abrís tu `.pdf` original en Adobe Acrobat o Edge sin haber exportado antes, no vas a ver las marcas nuevas que hiciste en Nodaria.
- **Duplica el binario en IndexedDB** (~86.8 MB en almacenamiento del navegador) si se usa `<input type="file">` en vez de *File System Access API*.

---

### Alternativa 3 — Modelo Híbrido: Identidad por `pdfFingerprint` + Sincronización bidireccional (PostgreSQL + Escritura directa opcional en el mismo `.pdf`)

**Cómo funcionaría:**
Combina lo mejor de la Alternativa 1 y la Alternativa 2:

1. **Identidad real del libro (`pdfFingerprint` + tabla/clave de documento):**
   - Nodaria identifica cada libro por su huella interna de PDF (no por `file.size` ni por un `block_id` efímero).
   - Al volver a cargar el mismo PDF (incluso si lo editaste en Edge/Acrobat y cambió su peso, o si quitaste el bloque), Nodaria reconoce el libro y **re-vincula automáticamente tus nodos y anotaciones**.
2. **Lectura automática al abrir (Otros programas → Nodaria):**
   - Al abrir el PDF, Nodaria detecta automáticamente cualquier marca nueva hecha en Acrobat/Edge/Preview y la sincroniza en memoria/PostgreSQL evitando duplicados por `/NM` (ID de anotación) o por página + rectángulo.
3. **Edición rápida en Nodaria + Guardado directo en el mismo `.pdf` (Nodaria → Otros programas):**
   - Mientras estudiás, cada resaltado/nota se guarda al instante en PostgreSQL (cero lag en libros de 86.8 MB).
   - En Chrome/Edge, abrís el PDF con **File System Access API** (0 MB duplicados en IndexedDB) y tenés un indicador tipo **"Cambios sin escribir en el PDF (3) · [Guardar en el PDF]"** (o guardado automático al pausar / salir). Al guardar, escribe las marcas nuevas/modificadas **directamente sobre tu mismo archivo `.pdf`** (conservando las externas y evitando duplicados con `/NM`).
   - En navegadores sin File System Access API (Firefox/Safari), ese mismo botón funciona como **Exportar PDF** descargable.
4. **Nodos conceptuales en PostgreSQL:**
   - Siguen viviendo exclusivamente en PostgreSQL, vinculados por `pdfFingerprint` / `sourceBlockId` / `sourcePageNumber` / `sourceAnnotationId`.

**Pros:**
- **Fluidez total al estudiar** (no reescribe 86.8 MB en cada resaltado).
- **Interoperabilidad bidireccional real sobre el mismo archivo `.pdf`** en Chrome/Edge (y respaldo limpio en otros navegadores).
- **No se pierden marcas ni vínculos de nodos** al desvincular o volver a abrir el libro, ni aunque otro programa cambie el tamaño del PDF.
- **Funciona 100% en web a costo \$0** (Vercel + Render + PostgreSQL) y permite futuras funciones sobre tus notas (búsqueda global, resúmenes, impresión).

**Contras:**
- **Mayor cuidado en la lógica de sincronización (conflictos/borrados):** si borrás una marca en Edge *después* de haberla importado en Nodaria, hay que decidir qué gana (por ejemplo: comparar `/NM` conocidos o marcar si el usuario quiere mantener la de Nodaria o sincronizar borrados).
- **Requiere 1 clic de permiso en Chrome/Edge** al reabrir el navegador para volver a habilitar lectura/escritura sobre el archivo en disco.

---

### Alternativa 4 — App de escritorio (Tauri / Electron) o servicio local de archivos

**Cómo funcionaría:**
- En lugar de vivir solo en el navegador, Nodaria tendría acceso directo al sistema de archivos sin permisos del navegador y podría usar **guardado incremental de PDF** (anexar solo unos pocos KB al final del archivo de 86.8 MB en milisegundos, igual que hace Adobe Acrobat).

**Pros:**
- Sin prompts de permisos del navegador y guardado incremental ultrarrápido.

**Contras:**
- Cambia por completo el alcance del MVP (deja de ser una app web pura desplegable gratis en Vercel/Render y agrega complejidad de empaquetado/instaladores). Conviene dejarlo solo como idea para una fase muy posterior si hiciera falta.

---

## 4. Tabla Comparativa

| Criterio | Hoy | Alt. 1: Solo en el `.pdf` | Alt. 2: PostgreSQL + `fingerprint` | Alt. 3: Híbrida (`fingerprint` + escritura en `.pdf`) |
| :--- | :--- | :--- | :--- | :--- |
| **Lee marcas de Acrobat/Edge automáticamente** | Parcial (muestra, import manual) | **Sí, 100% automático** | **Sí** (auto-import configurable) | **Sí, automático** |
| **Guarda marcas de Nodaria en el mismo `.pdf`** | No (descarga copia) | **Sí** (Chrome/Edge) | No (descarga copia) | **Sí** (Chrome/Edge, copia en otros) |
| **Velocidad con PDF de 86.8 MB** | Muy rápida | Lenta al guardar (1–3 s) | **Muy rápida** | **Muy rápida** al marcar + guardado diferido al PDF |
| **Sobrevive a borrar y volver a cargar el PDF** | No (cambia `block_id`/`size`) | **Sí** | **Sí** (por `pdfFingerprint`) | **Sí** (por `pdfFingerprint` + `/NM`) |
| **Duplica 86.8 MB en IndexedDB** | Sí | **No** (usa FileHandle) | Sí (salvo FileHandle) | **No** (usa FileHandle en Chrome/Edge) |
| **Ver/buscar notas sin el PDF en esa PC** | Sí | No | **Sí** | **Sí** |
| **Funciona en todos los navegadores / \$0 web** | Sí | Solo escritura en Chromium | **Sí** | **Sí** (con degradación elegante) |
| **Complejidad técnica** | Baja | Media | Baja–Media | Media–Alta (sync por `/NM`) |

---

## 5. Qué conviene corregir sin importar la alternativa que elijamos

Hay **3 mejoras puntuales** que resuelven el problema que encontraste hoy en casi cualquier escenario:

1. **Usar el `pdfFingerprint` interno del PDF en lugar de `nombre + tamaño`:** así el libro sigue siendo reconocido aunque otro programa modifique su peso al guardar marcas.
2. **Separar "Desvincular / cambiar archivo PDF" de "Eliminar bloque":** hoy solo existe *Eliminar bloque* (que borra anotaciones por cascada). Agregar un botón de *Cambiar / revincular archivo* evita perder datos accidentalmente, y al re-subir un PDF con el mismo `pdfFingerprint` en la lección se pueden reconectar los nodos huérfanos (`sourceBlockId = null` con `sourcePageNumber`).
3. **Identificador `/NM` en cada anotación exportada:** al escribir un ID único (`nodaria-<id>`) en cada anotación que Nodaria incrusta en el PDF, Nodaria sabe exactamente qué marcas ya son suyas y cuáles vinieron de Acrobat/Edge, evitando duplicados al ir y volver entre programas.

---

## 6. Preguntas para decidir el próximo paso

1. ¿Usás principalmente **Chrome o Edge en tu PC** para estudiar? *(Si es así, File System Access API para leer y escribir directo sobre el mismo `.pdf` sin duplicar los 86.8 MB es totalmente viable.)*
2. Cuando hacés marcas en Nodaria, ¿preferís que se escriban sobre tu archivo `.pdf` original **bajo demanda** (ej. botón **"Guardar en el PDF" / `Ctrl+S`**) o preferís no tocar el archivo original y descargar copia?
3. Si abrís Nodaria en otro lugar sin el PDF de 86.8 MB a mano, ¿te importa poder leer igualmente tus notas y resaltados guardados en PostgreSQL (Alt. 2 / Alt. 3), o te alcanza con tenerlos dentro del archivo `.pdf` (Alt. 1)?
