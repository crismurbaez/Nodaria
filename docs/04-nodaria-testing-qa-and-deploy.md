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
- [ ] Reordenar los bloques, recargar la página (`F5`) y confirmar que el orden persiste.
- [ ] Editar el título/texto de un bloque y verificar que los cambios se guarden.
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
- [ ] En modo `active`, confirmar que la mascota muestra mensajes breves (y GIFs de estado) al cargar lección, vincular PDF, guardar una nota/nodo o responder una pausa.
- [ ] Cambiar a `muted` y verificar que pasa a imagen estática (`mascot-owl.png`) sin mensajes emergentes ni animaciones.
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
- [ ] **Reparación de PDF dañado (`Crear copia reparada` / `Reparar copia`):** abrir un PDF escaneado con daños estructurales, guardar un resaltado, verificar que aparece el aviso de reparación, pulsar **`Crear copia reparada`** y comprobar que el archivo `*-reparado.pdf` conserva el texto seleccionable, las anotaciones y se abre/edita/guarda sin avisos de corrupción en otros lectores de PDF.

### 2.7 Red Conceptual Interactiva (HU-09)
- [ ] Confirmar que el panel de **Red Conceptual** aparece debajo del visor de PDF a ancho completo.
- [ ] Crear un nodo desde una selección/anotación del PDF (`+ Nodo conceptual`), crear un segundo nodo, arrastrarlos, conectarlos con una etiqueta (`relationLabel`) y recargar (`F5`) para validar persistencia de `posX`, `posY` y aristas.
- [ ] Navegar el PDF a la página `1`, hacer clic en el nodo vinculado a la página `49` y confirmar que el visor salta automáticamente a la página `49`.
- [ ] Eliminar la anotación origen y confirmar que el nodo permanece intacto (`ON DELETE SET NULL`), y eliminar un nodo para confirmar que sus aristas desaparecen (`ON DELETE CASCADE`).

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