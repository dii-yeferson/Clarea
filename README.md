<div align="center">

# Clarea

### Investigación visual responsable

Prototipo multimodal para explorar señales visuales de uñas, palma y yema con un flujo de captura guiado, revisión de calidad e inferencia experimental.

<br />

**Proyecto de investigación · Perú · En desarrollo**

</div>

> **Alcance:** Clarea es un prototipo de investigación. No estima hemoglobina ni diagnostica, confirma o descarta anemia. Requiere validación prospectiva independiente antes de cualquier uso asistencial.

## El proyecto

Clarea reúne una interfaz de captura, una API de inferencia y un modelo visual congelado. La demo pública permite probar el modelo sin cuenta y devuelve el resultado solo a la pestaña actual. Un espacio privado con cuentas e historial es opcional y separado.

El objetivo del proyecto es estudiar cómo se combinan los descriptores de color y textura con representaciones visuales locales. La plataforma hace visible el proceso y sus límites; no sustituye una medición clínica.

## Cómo funciona

```mermaid
flowchart LR
    A[Interfaz web<br/>captura guiada] --> B[API FastAPI<br/>sin sesión]
    B --> C[Inferencia ONNX<br/>DINOv3 + fusión]
    C --> D[Resultado experimental<br/>solo en la pestaña]
    E[Espacio privado opcional<br/>Supabase Auth + PostgreSQL] -.-> B
```

1. La persona elige una fotografía de uñas y videos de palma y yema.
2. La interfaz envía las tres capturas a la API de inferencia pública.
3. La API comprueba formatos y procesa temporalmente los archivos con el modelo congelado.
4. El modelo combina 111 descriptores con representaciones visuales de uñas y palma.
5. Devuelve el score experimental a esa pestaña. En la demo pública no se crean cuentas, evaluaciones ni historial; los archivos se eliminan al terminar la petición.

## Resultados de investigación

El informe de tesis documenta 909 registros de origen, 831 elegibles y 701 con las tres modalidades. La validación anidada de desarrollo reportó AUROC media de **0,7541**. En el test histórico de 176 participantes, el artefacto congelado reportó AUROC de **0,7724**.

Estas cifras describen el experimento sobre el conjunto de origen. No son una validación externa o clínica ni garantizan desempeño en nuevos hospitales. La referencia disponible procede de hemoglobina estimada sin extracción de sangre mediante Rad-67; la confirmación clínica requiere una medición sanguínea independiente y un protocolo aprobado.

## Interfaz y experiencia

- Demo pública de portafolio en español, sin Supabase, registro ni historial; envía capturas a la API del modelo y elimina los archivos tras cada petición.
- Diseño adaptable en negro o blanco, con acentos violeta y limón; cambio de tema con icono y menú lateral móvil que se cierra al elegir una sección o tocar fuera.
- Uñas: subir una foto o video, tomar una foto o grabar video. Si se elige video, la interfaz extrae el fotograma central que acepta el modelo.
- Palma y yema: subir o grabar video. Las tres modalidades muestran vista previa, estado de carga y el resultado experimental del modelo.
- Acceso por cuenta, roles, historial, confirmación de laboratorio y exportaciones CSV/XLSX.
- Resumen local para preparar una hoja de trabajo institucional, sin enviar una solicitud ni datos de pacientes.
- PWA con una vista básica sin conexión.

## Stack

| Capa | Tecnología |
| --- | --- |
| Interfaz | HTML, CSS, JavaScript nativo y PWA |
| Servidor web local | Node.js 20+ |
| API | Python 3.12, FastAPI y Uvicorn |
| Inferencia | ONNX Runtime, DINOv3 ViT-S/16 y fusión logística |
| Persistencia de demo pública | Ninguna; inferencia sin sesión y sin historial |
| Espacio de investigación opcional | Supabase Auth y PostgreSQL con RLS |
| Hosting previsto | Vercel o Netlify para la web; Render para la API |

## Estructura

```text
clarea-research/
├── Data/
│   └── metadata.csv                 # Local; excluido de Git
├── Evidencia_notebook/
│   └── Anemia_Experimentos_Fuentes_y_Evidencia.zip
├── Web/
│   ├── backend/
│   │   ├── app/                     # API, sesiones, permisos e inferencia
│   │   ├── artifacts/               # Encoder ONNX y parámetros del modelo
│   │   └── requirements.txt
│   ├── public/                      # Interfaz, guías, estilos y recursos
│   ├── scripts/build.mjs
│   ├── supabase/migrations/         # Esquema y políticas SQL
│   ├── server.js
│   ├── package.json
│   ├── netlify.toml
│   └── render.yaml
├── .gitignore
└── README.md
```

Los nombres internos `hemovia_*` que aún aparecen en migraciones y permisos se conservan para mantener compatibilidad con el esquema de origen. La marca y los textos públicos de la aplicación usan Clarea.

## Ejecutar la demo de inferencia en local

### Requisitos

- Node.js 20 o posterior
- Python 3.12

### 1. Preparar e iniciar la API

En PowerShell, cambia a `Web/`:

```powershell
py -3.12 -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r backend/requirements.txt
```

No se necesita Supabase. Permite el origen local de la interfaz e inicia la API:

```powershell
$env:ALLOWED_ORIGINS = 'http://127.0.0.1:4175,http://localhost:4175'
.\.venv\Scripts\python.exe -m uvicorn backend.app.main:app --host 127.0.0.1 --port 8000
```

### 2. Iniciar la web

En otra ventana de PowerShell, también desde `Web/`:

```powershell
npm ci
$env:PUBLIC_DEMO_ONLY = 'true'
$env:PUBLIC_INFERENCE_API_URL = 'http://127.0.0.1:8000'
$env:PORT = '4175'
npm start
```

Abre [http://127.0.0.1:4175/](http://127.0.0.1:4175/). La documentación de la API está en [http://127.0.0.1:8000/docs](http://127.0.0.1:8000/docs). La API devuelve el resultado en memoria y no guarda archivos, predicciones ni historial.

### Compilar el frontend para portafolio

La demo pública no necesita Supabase. Para que el análisis real funcione en el host, configura `PUBLIC_INFERENCE_API_URL` antes de compilar. Desde `Web/`, ejecuta:

```powershell
npm ci
npm run build:demo
```

Al compilar para un host público, define `PUBLIC_INFERENCE_API_URL` con el origen HTTPS de la API. En la API, define `ALLOWED_ORIGINS` con el dominio exacto del frontend. Vercel y Netlify publican solo `Web/dist`; Render ejecuta FastAPI y el modelo. La web no necesita Supabase para la prueba pública.

## Despliegue

El modo de portafolio publica el frontend estático (`Web/dist`) y conecta la API pública de inferencia en Render. Para el despliegue de inferencia:

1. Despliega `Web/render.yaml` como API en Render y configura `ALLOWED_ORIGINS` con el dominio del sitio.
2. En Vercel o Netlify, define `PUBLIC_INFERENCE_API_URL` con el origen HTTPS de esa API y compila `Web/`.
3. No añadas secretos de Supabase para el modo público sin persistencia. Auth y PostgreSQL siguen disponibles para un espacio privado separado si se necesita después.

Para Vercel, configura `Web/` como directorio raíz; `Web/vercel.json` compila la demo en `dist`. No requiere Supabase. La configuración de la demo no reemplaza ningún proyecto o sitio ya publicado.

## Datos y licencias

`Data/metadata.csv` contiene variables demográficas, síntomas, mediciones y referencias a capturas; está excluido de Git para evitar publicar información vinculada con salud. La licencia del conjunto de datos de origen se identifica como CC BY 4.0 en la tesis y el [artículo de Valles-Coral et al.](https://doi.org/10.51252/rcsi.v5i2.955). El notebook y el paquete de evidencia conservan los resultados y fuentes de reproducibilidad descritos en el informe.

El encoder deriva de DINOv3 de Meta. Lee `Web/backend/artifacts/MODEL_CARD.md` y `Web/backend/artifacts/DINOv3_LICENSE.md` antes de reutilizarlo. El artefacto ONNX ocupa cerca de 82,6 MB. Las licencias de tipografías e iconos se incluyen junto a sus recursos.

El código de Clarea aún no tiene una licencia de software asignada. Define una con las personas titulares antes de publicar el repositorio como código abierto.

## Estado

Prototipo de investigación en desarrollo. La evaluación prospectiva, la revisión del protocolo y el desempeño por subgrupos siguen pendientes antes de considerar cualquier uso asistencial.
