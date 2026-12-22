# Nodaria — MVP Core (Fase 1): Especificación, Arquitectura y Guía Incremental

## 1. Propósito del Documento y Alcance del MVP
Este documento define el **MVP Core (Fase 1)** de **Nodaria**, una aplicación web de estudio personal diseñada para **un único usuario** (quien crea sus propias lecciones/capítulos, carga bloques de texto enriquecido y videos de YouTube, configura pausas interactivas, resalta/subraya/anota textos, imprime o exporta a PDF con o sin marcas y utiliza una mascota motivadora silenciable).

### 1.1 Qué SÍ incluye este MVP (Fase 1)
- **Perfil único de estudio:** sin roles múltiples (`teacher`/`student`), sin cursos grupales ni permisos complejos. Todo pertenece al usuario de estudio (`owner`).
- **Lecciones ordenadas por bloques:** creación, lectura, edición básica y reordenamiento de bloques `rich_text` y `video_interactive`.
- **Reproductor interactivo de YouTube:** integración mediante **YouTube IFrame Player API** guardando solo el `youtubeVideoId` (costo $0 de alojamiento de video).
- **Pausas interactivas (*checkpoints*):** detención automática en `timestamp_sec` con preguntas `multiple_choice` o `text_input`, retroalimentación inmediata y prevención de bucles al retroceder o reintentar.
- **Texto anotable por *offsets*:** resaltar, subrayar y agregar notas guardando `start_offset` y `end_offset` sobre el texto plano base sin mutar el contenido original.
- **Impresión y exportación a PDF (`@media print`):** modal previo a `window.print()` para elegir entre versión con resaltados/subrayados/notas o versión limpia, ocultando navegación/controles, convirtiendo videos en tarjetas de referencia con URL y respetando cortes de página.
- **Mascota motivadora silenciable:** widget flotante con mensajes breves ante eventos de estudio y controles para **Silenciar** (`muted`) u **Ocultar** (`hidden`), persistidos en `localStorage` y en base de datos.

### 1.2 Qué NO incluye este MVP (Fases Posteriores)
- Red conceptual visual con grafos, etiquetas editables ni enlaces entre capítulos/libros/videos.
- Ventanas emergentes (*modals/drawers*) de consulta cruzada de otros libros o capítulos.
- Importador automático de archivos `.docx` o `.pdf`, ni bloques de audio o GIFs subidos.
- Módulo de exámenes formales ni integración con Google Meet.
- Integración con IA (BYOK para DeepSeek / Gemini), exportación/importación de paquetes `.json`, calendario con alarmas/`.ics` o almacenamiento *Local-First* / PWA avanzada.

---

## 2. Stack Tecnológico y Principios de Ingeniería
- **Frontend:** **Angular** (componentes *standalone*, Signals/RxJS para estado reactivo) + **vanilla CSS** (sin frameworks CSS pesados, para control absoluto de overlays, marcas de texto, mascota flotante y `@media print`).
- **Backend:** API REST en **Node.js (NestJS o Express)** o **Python (Flask)** conectada a **PostgreSQL** (con **Prisma ORM** si se utiliza stack TypeScript/Node).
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
  - Puedo agregar bloques `rich_text` (texto plano o con párrafos/formato básico) y `video_interactive`, reordenarlos y persistirlos en PostgreSQL.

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
  - La mascota muestra mensajes cortos ante eventos como responder una pausa, guardar una nota o completar una lección, sin bloquear clics en el contenido principal.
  - Incluye controles accesibles para alternar entre **Activa**, **Silenciada** (sin mensajes emergentes/sonidos) y **Oculta**.
  - El estado elegido se guarda en `localStorage` y se sincroniza con el backend.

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
│   │   └── user-preference.model.ts
│   └── services/
│       ├── lesson-api.service.ts
│       ├── annotation-api.service.ts
│       ├── preference-api.service.ts
│       └── mascot.service.ts
├── features/
│   ├── lesson-list/
│   │   └── lesson-list.component.ts
│   ├── lesson-editor/
│   │   └── lesson-editor.component.ts
│   ├── lesson-viewer/
│   │   ├── lesson-viewer.component.ts
│   │   └── print-options-modal.component.ts
│   ├── interactive-video/
│   │   ├── youtube-player.component.ts
│   │   └── checkpoint-modal.component.ts
│   └── text-annotator/
│       └── annotatable-text.component.ts
├── shared/
│   └── mascot-widget/
│       └── mascot-widget.component.ts
├── app.component.ts
├── app.component.css
└── app.routes.ts
```

### 4.2 Backend (Node.js + NestJS/Express + Prisma, o equivalente en Python/Flask)
```text
backend/src/
├── config/
│   └── env.ts
├── db/
│   └── prisma/
│       └── schema.prisma
├── modules/
│   ├── lessons/
│   ├── blocks/
│   ├── checkpoints/
│   ├── annotations/
│   └── preferences/
└── app.module.ts (o app.py)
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

### Paso 3: Reproductor interactivo de YouTube con pausas (*checkpoints*)
1. Implementá `youtube-player.component.ts` cargando la YouTube IFrame Player API y un helper de extracción de `youtubeVideoId`.
2. Agregá el bucle de monitoreo de tiempo mientras reproduce, disparo de `pauseVideo()` al llegar a `timestamp_sec`, `checkpoint-modal.component.ts` (*multiple choice* y *text_input*) y registro de `resolvedCheckpointIds` en memoria.
3. **Qué probar:** cargá un video de YouTube con al menos un *checkpoint* *multiple choice* y uno de texto. Verificá que pause en el segundo exacto, muestre la pregunta, reanude al continuar y no vuelva a pausar en bucle si retrocedés.
4. **Ajustes:** afiná tiempos de polling, estilos del modal y mensajes de error de YouTube.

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