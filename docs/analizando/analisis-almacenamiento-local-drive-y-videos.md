# Análisis de Arquitectura: Almacenamiento Local, Sincronización con Google Drive y Videos desde Drive en Nodaria

Este informe analiza en profundidad si conviene mover la persistencia de **Nodaria** desde un servidor remoto con PostgreSQL hacia un modelo **local + Google Drive**, cómo lograr acceso completo desde cualquier dispositivo y si hoy (o a futuro) es viable reproducir videos alojados en Google Drive con pausas interactivas.

---

## Resumen Ejecutivo (Respuestas Directas)

1. **¿Se puede guardar todo localmente en la PC del usuario en vez de en PostgreSQL remoto?**  
   **Sí, totalmente.** De hecho, una arquitectura **Local-First** (guardar primero en la base de datos local del navegador —IndexedDB/SQLite WASM— y sincronizar por lotes) elimina el 95 %+ del tráfico de red, hace la app instantánea y permite estudiar sin conexión a internet.
2. **¿Se puede usar Google Drive para tener las lecciones completas en cualquier dispositivo y lugar?**  
   **Sí.** Es una estrategia muy utilizada llamada **BYOS (*Bring Your Own Storage*)**: cada usuario guarda sus lecciones, anotaciones, nodos y PDFs en **su propio Google Drive**. Esto te permite ofrecer acceso multi-dispositivo con **costo de almacenamiento y base de datos prácticamente $0**, aunque introduce desafíos técnicos concretos (verificación OAuth de Google, manejo de conflictos entre dispositivos y dependencia de cuenta Google).
3. **¿Se pueden usar HOY, tal como está la aplicación, videos de Google Drive?**  
   **No.** Hoy Nodaria únicamente acepta enlaces de **YouTube** porque el reproductor interactivo depende de la API oficial de YouTube para leer el segundo exacto y pausar automáticamente el video en cada pregunta (*checkpoint*). Más abajo se explica por qué y qué habría que hacer para soportarlos.

---

## 1. Diagnóstico Actual: Qué Viaja Hoy a PostgreSQL y Cuánto Tráfico Genera

Antes de cambiar de arquitectura, conviene medir con precisión qué está ocurriendo hoy en Nodaria:

| Tipo de dato | Dónde vive hoy | Peso aproximado | Tráfico hacia el servidor actual |
| :--- | :--- | :--- | :--- |
| **Archivos PDF** (ej. libro de ~87 MB) | **Local** en el equipo / navegador (File System Access + IndexedDB) | 5 MB – 150 MB | **0 bytes** (nunca se suben al backend ni a PostgreSQL) |
| **Lecciones y bloques** | PostgreSQL | 1 – 5 KB por lección | Bajo (al abrir o crear lecciones) |
| **Anotaciones, notas y textos libres** | PostgreSQL (+ dentro del PDF al guardar) | 0.5 – 2 KB por anotación | **Medio-Alto en frecuencia**: hoy cada clic de edición, cambio de color, tamaño o arrastre envía un `PATCH` HTTP |
| **Mapa de conceptos (nodos y aristas)** | PostgreSQL | 0.5 – 1 KB por nodo/arista | **Medio-Alto en frecuencia**: cada vez que sueltas un nodo o modificas una arista envía un `PATCH` HTTP |
| **Preferencias visuales** (zoom, diseño, ubicaciones del resumen, marcadores) | **Local** (`localStorage`) | 5 – 50 KB | **0 bytes** (pero hoy **no** se sincronizan entre dispositivos) |
| **Videos** | YouTube (streaming directo desde YouTube) | 0 bytes en tu servidor | **0 bytes** hacia tu backend (solo metadatos de pausas/intentos) |

> **Hallazgo clave:** Hoy tu servidor **no** sufre por peso de datos (porque los PDFs y videos ya no pasan por tu backend), sino por **cantidad de solicitudes pequeñas (*chattiness*)** y porque las **preferencias locales y los archivos PDF no viajan entre dispositivos**. Si hoy abres Nodaria en una tablet o en otra PC, verías tus nodos y anotaciones de PostgreSQL, pero **no tendrías el archivo PDF ni tus preferencias de diseño** hasta copiarlos manualmente.

---

## 2. Almacenamiento Local vs. Remoto vs. Google Drive: Comparativa de 5 Arquitecturas

![Comparativa visual de arquitecturas de almacenamiento para Nodaria](./arquitecturas-nodaria.svg)

### Opción 1 — PostgreSQL Remoto Optimizado (Evolución de lo actual)
Mantienes PostgreSQL en la nube, pero agregas una **capa de caché local + envío por lotes (*debouncing/batching*)**: en lugar de mandar 40 `PATCH` en un minuto mientras acomodas nodos, el frontend acumula cambios en memoria/IndexedDB y envía 1 solo paquete cada 3–5 segundos.
- **Pros:** Sincronización real multi-dispositivo confiable, consultas rápidas, cero conflictos graves, control total del producto, funciona para cualquier usuario (tenga o no cuenta de Google).
- **Contras:** No resuelve por sí solo dónde alojar los **PDFs pesados** (87 MB × 500 usuarios = 43 GB de almacenamiento + tráfico de descarga), lo que requeriría pagar almacenamiento tipo S3/Cloudflare R2 o que el usuario conecte Drive solo para archivos.

### Opción 2 — 100 % Local-First + Google Drive como Nube Personal (BYOS, sin PostgreSQL)
La aplicación pasa a ser una **SPA estática** (hospedable gratis en Cloudflare Pages, Vercel o Netlify). Todo se guarda al instante en **IndexedDB** del navegador del usuario y se sincroniza automáticamente con una carpeta propia en **Google Drive** del usuario (ej. `/Nodaria/`).
- **Cómo funcionaría en la práctica:**
  1. **Al estudiar:** todo ocurre en local en IndexedDB (0 tráfico, velocidad instantánea, funciona incluso en un avión sin internet).
  2. **Sincronización:** en segundo plano, Nodaria sube archivos JSON livianos por lección (`lesson-<uuid>.json`, ~20–200 KB) y, si el usuario lo activa, copia los PDFs a `/Nodaria/pdfs/` en su Drive.
  3. **Desde otro dispositivo (celular, tablet, notebook del trabajo):** el usuario entra a la web de Nodaria, pulsa *"Conectar con Google Drive"*, y en segundos descarga el índice de sus lecciones + sus anotaciones, nodos, preferencias y PDFs bajo demanda.
- **Pros:**
  - **Costo de servidor y base de datos: $0** (escala a 10 o 10.000 usuarios sin pagar PostgreSQL ni almacenamiento de PDFs).
  - **Privacidad máxima:** los libros y apuntes del usuario nunca tocan tu servidor; permanecen en su propio Drive.
  - **Lecciones 100 % portables** (incluyendo PDFs, preferencias de diseño, tamaños, marcadores y mapa conceptual) en cualquier dispositivo.
  - **Offline real** (PWA instalable en Windows, Mac, Android e iOS).
- **Contras y riesgos reales (muy importantes):**
  - **Conflictos entre dispositivos:** Google Drive guarda *archivos*, no filas de una base de datos. Si editas la misma lección en PC y en tablet sin sincronizar antes, sobrescribir un único JSON perdería cambios. **Solución obligatoria:** dividir en archivos por lección + usar marcas de tiempo por elemento (`updatedAt` + *tombstones* de borrado) para hacer *merge* inteligente a nivel de anotación/nodo antes de subir.
  - **Verificación OAuth de Google:**
    - Si usas el permiso **`https://www.googleapis.com/auth/drive.file`** (acceso únicamente a archivos creados por Nodaria o elegidos explícitamente por el usuario con Google Picker) o **`drive.appdata`** (carpeta oculta de la app), **NO** es un permiso restringido y **NO** requiere auditoría CASA paga (solo verificación estándar gratuita de Google, que toma ~1–3 semanas).
    - Si pidieras permiso de acceso total al Drive (`drive` o `drive.readonly`), Google exige una **auditoría de seguridad anual CASA** que puede costar varios miles de dólares. **Por eso nunca se debe pedir acceso total, solo `drive.file`.**
  - **Sin backend propio:** pierdes funciones futuras tipo colaboración en tiempo real entre usuarios, cuentas sin Google o compartir lecciones públicas con un enlace (a menos que agregues un backend liviano después).
  - **Límites de cuota de navegador (iOS Safari):** Safari puede limpiar IndexedDB si no abres la app en >7 días en sitios no instalados como PWA; al estar respaldado en Google Drive, simplemente se vuelve a descargar al iniciar sesión.

### Opción 3 — Arquitectura Híbrida (Local-First + PostgreSQL ligero + Google Drive para archivos pesados)
Es el "mejor de ambos mundos" si planeas convertir Nodaria en un **producto SaaS multiusuario**:
- **IndexedDB local** para velocidad instantánea, trabajo offline y reducir tráfico en un 90 % (envía *deltas* agrupados cada varios segundos).
- **PostgreSQL ligero** (ej. Neon, Supabase o Railway, donde los tiers gratuitos/económicos aguantan decenas de miles de anotaciones porque son texto puro de pocos KB) para cuentas, sincronización sin conflictos de lecciones/nodos/anotaciones/preferencias y funciones sociales futuras.
- **Google Drive (opcional por usuario)** únicamente para guardar/sincronizar los **PDFs pesados** (y eventualmente videos) sin que tú pagues almacenamiento ni ancho de banda de archivos grandes.

### Opción 4 — Carpeta Local del Equipo ("Bóveda" estilo Obsidian)
Nodaria lee y escribe archivos en una carpeta elegida por el usuario (ej. `Documentos/Nodaria`), y el propio usuario sincroniza esa carpeta usando Google Drive para Escritorio, OneDrive, iCloud o Syncthing.
- **Pros:** Cero configuración de OAuth de Google, cero servidor, control total del usuario.
- **Contras graves para tu objetivo:** **No funciona bien en celulares ni tablets** ni en computadoras ajenas donde no tengas instalada la app de sincronización de escritorio; además Firefox y Safari **no soportan** acceso persistente de lectura/escritura a carpetas locales (File System Access API solo está completo en Chrome/Edge).

---

### Opción 5 — Modelo Freemium Rentable: Free ($0 para ti) + Nodaria Plus (Nube Gestionada con Ganancia)
Esta opción toma la **Opción 3 (Híbrida)** y la convierte en un **modelo de negocio sostenible** donde **cada usuario gratuito te cuesta $0** y **solo quien paga el plan Plus (o paquetes de uso) consume infraestructura paga**, cubriendo costos y generando un margen de ganancia directa para Nodaria.

#### 1. Separación clara de planes
- **Plan Gratuito (Nodaria Free — Costo $0 para Nodaria):**
  - Toda la app de estudio funciona completa en **Local-First (IndexedDB)** con velocidad instantánea y modo offline.
  - Sincronización multi-dispositivo **opcional usando el propio Google Drive del usuario (BYOS)** o copia manual (`.nodaria`).
  - Videos de **YouTube**, videos **locales** y videos de **su propio Google Drive**.
  - **Tráfico a tu base de datos y almacenamiento en tu servidor: 0 bytes.** Puedes tener 500 o 50.000 usuarios gratuitos sin que tu factura mensual suba un centavo (el frontend estático se sirve gratis en Cloudflare Pages / Vercel).
- **Plan de Pago (Nodaria Plus — Nube Gestionada + Comodidad Total):**
  - **Sincronización automática en la nube de Nodaria (PostgreSQL por lotes):** inicia sesión desde cualquier dispositivo (PC, tablet, celular, incluso sin cuenta de Google) y todas tus lecciones, anotaciones, nodos, marcadores y preferencias de diseño aparecen al instante y sin conflictos.
  - **Almacenamiento gestionado de PDFs (y opcionalmente videos cortos) en Cloudflare R2:** el usuario no tiene que configurar Google Drive ni preocuparse por permisos de carpetas; sube su PDF una vez y lo abre desde cualquier lugar.
  - **Extras de alto valor (casi costo $0 para ti):** historial de versiones/respaldos automáticos de lecciones, compartir lecciones o mapas conceptuales con un enlace (solo lectura o duplicable), exportación avanzada a PDF/Markdown, y en el futuro funciones opcionales con IA (resúmenes/tarjetas) con cupo mensual.

#### 2. Cómo implementarlo técnicamente (sin duplicar código)
1. **Patrón de Doble Motor (`NodariaStorageRepository`) en Angular:**
   - Todos los componentes (Visor PDF, Mapa de conceptos, Lecciones, Video) hablan siempre con una única interfaz de datos (`NodariaStorageRepository`), nunca directamente con `HttpClient` ni con Drive.
   - Si `user.plan === 'free'` → se activa `LocalAndDriveRepository` (IndexedDB + sincronización opcional con Google Drive del usuario).
   - Si `user.plan === 'plus'` → se activa `LocalAndCloudRepository` (IndexedDB local como caché offline + sincronización por lotes hacia tu Backend/PostgreSQL + Cloudflare R2 para PDFs).
2. **Subida/descarga directa con URLs firmadas (*Presigned URLs*):**
   - Cuando un usuario Plus sube o abre un PDF de 87 MB, tu backend Node.js **nunca** transfiere esos 87 MB. Solo verifica en PostgreSQL:
     1) ¿El usuario tiene `plan === 'plus'` activo?
     2) ¿`storageUsedBytes + fileSize <= storageQuotaBytes`?
   - Si pasa ambos controles, el backend genera una **URL firmada temporal (válida 5 minutos)** contra **Cloudflare R2**, y el navegador sube/descarga el archivo directamente desde R2.
   - **Por qué Cloudflare R2 es fundamental (y no AWS S3 tradicional):** AWS S3 cobra ~$0.09/GB cada vez que alguien *descarga* un archivo (si un alumno abre un libro de 100 MB 20 veces, son 2 GB de tráfico). **Cloudflare R2 cobra $0 por tráfico de descarga (*zero egress fees*)** y solo ~$0.015 por GB almacenado al mes (con los primeros 10 GB gratis).
3. **Medición de uso y límites para proteger tu margen (*Metering*):**
   - En PostgreSQL, la tabla `users` (o `subscriptions`) lleva: `plan` (`'free' | 'plus'`), `storageQuotaBytes` (ej. `5 GB` o `10 GB`), `storageUsedBytes`, `status` (`'active' | 'past_due' | 'canceled'`) y `currentPeriodEnd`.
   - También puedes ofrecer **paquetes extra por uso** (ej. *"+10 GB adicionales por +$1.50/mes"* o modalidad **Plus Base + GB extra**), evitando que un solo usuario que suba 200 GB de videos te genere pérdidas.
4. **Migración limpia entre planes (Free ↔ Plus):**
   - **Free → Plus:** al activar la suscripción, un asistente de 1 clic sube automáticamente sus lecciones locales/Drive a la Nube de Nodaria.
   - **Plus → Free (si cancela):** se concede un **período de gracia (ej. 30 días)** donde sus datos quedan en modo lectura en la nube y puede pulsar *"Bajar todo a mi equipo / pasar a mi Google Drive"* sin perder jamás un solo apunte ni nodo. Esto genera enorme confianza y evita reclamos.

#### 3. Números reales: costos, cobro y margen de ganancia
Cálculo orientativo realista para **Nodaria Plus** (ej. incluyendo **10 GB de nube para PDFs/archivos + sincronización PostgreSQL multi-dispositivo**):

| Concepto de costo por usuario Plus / mes | Estimación real (USD) | Notas |
| :--- | :---: | :--- |
| **Almacenamiento (10 GB en Cloudflare R2)** | `$0.15` *(uso promedio real ~2 GB = `$0.03`)* | $0.015/GB almacenado · **$0 por descargas** |
| **Fracción de PostgreSQL + Backend API** | `$0.15 – $0.35` | Con caché local y sync por lotes, un servidor de $15–$25/mes soporta cientos de usuarios Plus |
| **Comisión de pasarela de pagos** *(ej. sobre $4.99)* | `~$0.55 – $0.75` | ~5 % + $0.50 en Merchant of Record (o menos en cobro anual) |
| **Costo variable total estimado / usuario Plus** | **`~$0.85 – $1.25 / mes`** | Con plan anual la comisión fija se divide entre 12 y el costo baja a `~$0.45 – $0.70/mes` |

- **Precio sugerido ejemplo:**
  - **Nodaria Plus Mensual:** **$3.99 – $4.99 USD/mes** → ganancia neta estimada de **~$2.70 – $3.80 USD/mes por suscriptor** (margen neto ~68 %–76 %).
  - **Nodaria Plus Anual:** **$39 – $49 USD/año** → reduce drásticamente comisiones bancarias y mejora flujo de caja.
  - **Extra por espacio (opcional por uso):** **+$1.50 – $2.00 USD/mes por cada +15 GB** (costo real en R2: $0.225 → margen >80 %).
- **Punto de equilibrio:** con infraestructura base de ~$20/mes (PostgreSQL + backend mínimo), a partir de **~6 a 8 suscriptores Plus** el proyecto se paga solo y todo el resto es ganancia neta para ti — sin importar si tienes 5.000 usuarios gratuitos usando el modo local/Drive ($0 de costo).

#### 4. Cómo cobrar legalmente y automatizar suscripciones (desde Latinoamérica / Argentina)
- **Para cobro global (USD / tarjeta / PayPal):** usar un **Merchant of Record (MoR)** como **Lemon Squeezy**, **Paddle** o **Polar.sh**. Ellos actúan como revendedor legal, calculan y pagan automáticamente el IVA/impuestos de cada país del comprador, gestionan renovaciones/facturas y envían un *webhook* a tu backend (`subscription_active`, `subscription_cancelled`) que actualiza el campo `plan` del usuario automáticamente.
- **Para cobro local (Argentina / LATAM en moneda local):** **Mercado Pago Suscripciones** (se puede combinar: Mercado Pago para ARS/LATAM y Lemon Squeezy/Paddle para el resto del mundo).
- **Alternativa de "pago por uso puro" (créditos / prepago):** si prefieres que el usuario no tenga suscripción fija mensual, puedes vender **recargas de saldo o paquetes anuales de espacio/nube** (por ejemplo, *"1 año de Nube Nodaria 5 GB por $19 USD"*), evitando los costos altos de comisiones en micro-pagos mensuales pequeños.

---

### Tabla Comparativa Resumida

| Criterio | Opción 1 (PostgreSQL remoto) | Opción 2 (Local + Google Drive BYOS) | Opción 3 (Híbrida: Local + PG + Drive) | Opción 4 (Carpeta local) | Opción 5 (Freemium: Free $0 + Plus Rentable) |
| :--- | :---: | :---: | :---: | :---: | :---: |
| **Tráfico a tu servidor** | Alto (si no se agrupa) | **Cero ($0)** | Muy bajo (solo texto en lotes) | **Cero ($0)** | **$0 en Free** / Muy bajo en Plus |
| **Costo mensual (1.000 usuarios)** | Medio-Alto (si guarda PDFs) | **~$0** | Bajo ($0 – $25/mes) | **$0** | **Autofinanciado y rentable** (Free = $0; Plus deja ganancia) |
| **Lecciones completas en cualquier dispositivo** | Parcial (faltan PDFs) | **Sí (datos + PDFs)** | **Sí (datos + PDFs)** | No (solo PCs con sync) | **Sí en ambos** (Drive en Free; Nube 1-clic en Plus) |
| **Funciona sin internet (offline)** | No | **Sí (100 %)** | **Sí (100 %)** | Solo en escritorio | **Sí (100 % en Free y Plus)** |
| **Complejidad de conflictos multi-dispositivo** | Baja | Media (requiere *merge* por ítem) | Baja-Media | Media | Media en Free / Baja en Plus |
| **Complejidad de implementación** | Muy baja | Media-Alta | Media | Media | Alta (doble motor + Auth + Pagos + Cuotas), **modularizable en fases** |
| **Dependencia de cuenta Google** | Ninguna | Alta (requiere Google para sync) | Opcional (solo para archivos grandes) | Ninguna | Opcional en Free / **Ninguna en Plus** |
| **Potencial de ingresos para Nodaria** | No definido | Bajo (donaciones) | Medio | Bajo | **Alto (modelo SaaS sano con margen 65–80 %)** |

---

## 3. Análisis Técnico: ¿Se Pueden Usar Videos de Google Drive?

### 3.1. Estado ACTUAL (hoy en el código)
**No, hoy no funciona.** Verificando el código actual de Nodaria:
- En `frontend/src/app/features/interactive-video/youtube.util.ts`, `extractYoutubeVideoId()` valida estrictamente que el enlace pertenezca a `youtube.com`, `youtu.be`, `m.youtube.com`, `youtube-nocookie.com` o sea un ID de YouTube de 11 caracteres. Un enlace de Google Drive (`https://drive.google.com/file/d/.../view`) es rechazado inmediatamente con el mensaje de enlace inválido.
- En `frontend/src/app/features/interactive-video/youtube-player.component.ts`, el reproductor usa `YT.Player` (`https://www.youtube.com/iframe_api`) para consultar `player.getCurrentTime()` cada **250 ms** y ejecutar `player.pauseVideo()` / `player.playVideo()` cuando llega una pausa interactiva (*checkpoint*).

### 3.2. ¿Se PODRÍA soportar videos de Google Drive en el futuro?

Sí, pero **hay una trampa técnica muy importante** que casi todos descubren tarde. Existen dos formas de reproducir un video de Google Drive en una web, y solo una sirve para las pausas interactivas de Nodaria:

#### Enfoque A — Embeber el visor `<iframe>` de Google Drive (`/file/d/<ID>/preview`)
- **Cómo funciona:** pones un `<iframe src="https://drive.google.com/file/d/ID/preview">` en pantalla.
- **El problema fatal:** Google Drive **NO ofrece ninguna API de JavaScript** para su `<iframe>` (a diferencia de YouTube o Vimeo). Por seguridad del navegador (*Same-Origin Policy*), Nodaria **no puede saber en qué segundo está el video, ni pausarlo, ni reanudarlo**.
- **Veredicto:** Solo serviría para ver un video pasivo **sin pausas interactivas**.

#### Enfoque B — Reproductor HTML5 `<video>` nativo conectado a Google Drive API (OAuth)
- **Cómo funciona:** el usuario conecta su cuenta de Google (con el mismo permiso `drive.file` + selector oficial **Google Picker** para elegir el video de su Drive). Nodaria obtiene los bytes del video desde la API oficial de Google Drive (`GET https://www.googleapis.com/drive/v3/files/{fileId}?alt=media` con cabecera `Authorization: Bearer <token>`) y los reproduce en un elemento HTML5 `<video>` nativo.
- **Por qué SÍ funciona con pausas interactivas:** el elemento `<video>` de HTML5 ofrece control total y exacto (`video.currentTime`, `video.pause()`, `video.play()`, evento `timeupdate`, velocidad `0.5x–2x`, subtítulos `.vtt`, pantalla completa). Las pausas interactivas funcionarían incluso **más precisas y fluidas** que en YouTube.
- **Limitaciones técnicas a tener en cuenta:**
  1. **Streaming en videos largos:** si descargas un video de 400 MB completo a memoria como `Blob` antes de reproducir, tardaría mucho y consumiría RAM. Para reproducir videos largos al instante se necesita reproducir por fragmentos (*HTTP Range requests*), lo cual en un navegador con cabecera `Authorization` requiere un pequeño **Service Worker** (que intercepta las peticiones del `<video>` y les inyecta el token de Google Drive soportando `Range` bytes) o el uso de `MediaSource Extensions`. Es 100 % factible y elegante, pero requiere esa pieza técnica.
  2. **Formatos soportados por el navegador:** funcionará perfecto con `.mp4` (H.264/AAC) y `.webm`. Archivos `.mkv` o `.avi` subidos a Drive no son reproducibles directamente por `<video>` (Drive los transcodifica solo dentro de su propio visor `preview`, no en `alt=media`).
  3. **Nunca usar el truco de enlaces públicos `uc?export=download`:** Google bloquea archivos >100 MB con una pantalla HTML de advertencia de antivirus, aplica límites estrictos de tráfico y bloquea por CORS. Con la API oficial + OAuth del propio usuario esto **no** ocurre para archivos de su propiedad.

#### Bonus — Videos Locales del Equipo (`.mp4` / `.webm`)
Si abstraemos el reproductor de Nodaria con una interfaz común (un adaptador para **YouTube** y otro para **HTML5 `<video>`**), con prácticamente el mismo esfuerzo ganarías soporte para:
1. **YouTube** (como hoy).
2. **Videos locales del equipo** (igual que los PDFs locales: 0 tráfico, instantáneo, con pausas interactivas).
3. **Videos privados desde Google Drive** (si el usuario conecta Drive).
4. **Enlaces directos `.mp4` / `.webm` o Vimeo** (Vimeo sí tiene API oficial de iframe igual que YouTube).

---

## 4. Recomendación Estratégica para Nodaria

La mejor decisión depende de cuál es tu visión principal para Nodaria en los próximos 6–12 meses:

### Escenario A — Uso personal / estudio propio o app gratuita sin costos de servidor
> **Recomendación: Opción 2 (Local-First en IndexedDB + Sincronización con Google Drive usando `drive.file`).**
- **Por qué:** Tu costo operativo mensual será **$0**, tus lecciones completas (anotaciones, nodos, preferencias **y los archivos PDF pesados**) estarán disponibles en tu PC, notebook, tablet o celular, y además podrás reproducir tus propios **videos `.mp4` desde Google Drive o locales** con pausas interactivas.
- **Cómo migrar sin tirar el trabajo actual:** crear una interfaz de almacenamiento en Angular (`StorageRepository`) con dos implementaciones intercambiables: `HttpBackendRepository` (tu backend PostgreSQL actual) y `LocalDriveRepository` (IndexedDB + sincronización por lotes hacia Google Drive). Así puedes seguir usando todo lo construido hoy mientras migras gradualmente.

### Escenario B — Producto público multiusuario (SaaS) con cuentas, planes o colaboración
> **Recomendación: Opción 3 (Híbrida: Local-First en IndexedDB + PostgreSQL ligero por lotes + Google Drive opcional para PDFs/Videos).**
- **Por qué:** Mantienes todo tu backend PostgreSQL/Prisma ya probado y funcional, reduces drásticamente el tráfico de red (acumulando cambios locales en IndexedDB y sincronizando en lotes cada pocos segundos), evitas problemas de conflictos multi-dispositivo en datos estructurados y **delegas a Google Drive únicamente los archivos pesados (PDFs y videos)** para que el almacenamiento no dispare tus costos de servidor.

### Escenario C — Producto abierto al público con plan Gratis ($0 de costo) + monetización sostenible (Nodaria Plus)
> **Recomendación: Opción 5 (Freemium por niveles: Free Local/Drive + Plus Nube Gestionada en PostgreSQL + Cloudflare R2).**
- **Por qué:** Es el modelo más sano financieramente para una app independiente (similar al éxito de **Obsidian**, cuya app es 100 % gratis en local y cobra por *Obsidian Sync* en la nube). Creces sin miedo a que los usuarios gratuitos te fundan el servidor, y cada usuario que valora la comodidad de sincronizar sin configurar nada ni depender de Drive paga su propio costo + una ganancia neta clara para ti.
- **Hoja de ruta recomendada por fases (para no complicar el MVP ahora):**
  1. **Fase 1 (Base arquitectónica):** introducir la interfaz `NodariaStorageRepository` + caché local en IndexedDB (reduce tráfico desde el día 1 y prepara ambos motores).
  2. **Fase 2 (Motor Free $0):** agregar sincronización opcional con Google Drive (`drive.file`) + importar/exportar `.nodaria` y soporte a videos locales / Drive HTML5.
  3. **Fase 3 (Motor Plus Rentable):** agregar autenticación multiusuario, Cloudflare R2 con *presigned URLs* + control de cuotas (`storageUsedBytes`) e integración de pagos (Lemon Squeezy / Paddle / Mercado Pago) con webhooks de activación automática.

---

## 5. Preguntas Clave para Definir el Siguiente Paso

Cuando decidas si quieres avanzar hacia alguno de estos modelos, conviene definir estas 4 preguntas:

1. **¿Cuál es el objetivo principal de Nodaria hoy?** ¿Uso personal / pequeño grupo con costo $0 (Opción 2), o lanzar una versión pública con plan Free ($0) + Nodaria Plus rentable (Opción 5)?
2. **En caso de elegir Nodaria Plus:** ¿prefieres un esquema de **suscripción mensual/anual con cupo incluido** (ej. 10 GB incluidos + extras opcionales) o **paquetes prepagos anuales** por volumen de espacio?
3. **Respecto a los PDFs en el modo gratuito:** ¿quieres que Nodaria suba automáticamente una copia de los PDFs a la carpeta de Google Drive del usuario, o que el usuario elija qué PDFs sincronizar?
4. **Respecto a los videos:** ¿tus videos en Drive suelen ser clases grabadas en `.mp4` (donde necesitas pausas interactivas con preguntas), o también te serviría simplemente poder verlos sin pausas?
