# Candidata de la tesis: DINOv3 local + fusión 111

Versión 20261016.1. Encoder oficial DINOv3 ViT-S/16 congelado, promedio de tokens locales de uñas y palmas, y 111 características de uñas, palmas y señal roja de yema. Las tres ramas y el combinador son regresiones logísticas; sus transformaciones lineales se exportan en `fusion.json`.

El ajuste final utilizó 525 participantes de desarrollo, agrupados en 523 grupos. El umbral 0,26861885032089877 se fijó por Youden sobre predicciones OOF agrupadas de desarrollo. El test no intervino en ese ajuste. AUROC de desarrollo anidado: 0,7540581082804221; no representa validación externa ni garantiza desempeño en nuevas instituciones.

La API recibe una fotografía de uñas, un video de palma y uno de yema por evaluación. La palma se representa con tres momentos (50 %, 70 %, 90 %). Los medios se procesan temporalmente y se eliminan después de la petición; no se usan para reentrenamiento. El score y la clasificación se devuelven a la sesión del navegador; no se conserva un historial de predicciones en la base de datos.

## Verificación técnica de la conversión

`deployment_verification.json` registra la equivalencia comprobada contra los pesos originales y las funciones del notebook. Las comprobaciones usan entradas sintéticas y capturas del split train original. No miden desempeño clínico, no seleccionan umbrales y no son un nuevo experimento de test.

El resize bilineal de Pillow puede diferir del de torchvision en una unidad uint8; la comparación comprueba también el efecto sobre embeddings, score y clasificación. La equivalencia se entiende dentro de las tolerancias documentadas, no como identidad de bits del encoder.

Las huellas de los archivos Python usan UTF-8 con saltos LF para conservar la comprobación entre Windows y Linux. La API verifica además la huella del encoder al cargarlo. Si cambia el modelo o su código sin regenerar una verificación aprobada, la inferencia queda deshabilitada.

## Uso y límites

Demostración institucional de investigación. No estima hemoglobina ni confirma o descarta anemia. Requiere validación prospectiva independiente, revisión del protocolo de captura y evaluación de diversidad y desempeño por subgrupos antes de uso asistencial. Más datos autorizados pueden ayudar; cualquier mejora deberá demostrarse con evaluación independiente.

Encoder derivado de Meta DINOv3, pesos `dinov3_vits16_pretrain_lvd1689m-08c60483.pth`, código oficial fijado al commit `6876159a11b4df116f30f667f8c9888617df0751`. Se adjunta la licencia DINOv3 en `DINOv3_LICENSE.md`.
