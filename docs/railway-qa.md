# Brotar en Railway para revisión de QA

La instancia de QA funciona en la infraestructura de Railway. Una vez publicada, el equipo puede entrar con la laptop del instalador apagada. Usá únicamente los datos de práctica del proyecto.

## Preparar el servicio

1. En Railway, elegí un espacio Free o Trial sin método de pago. Creá un proyecto vacío y agregá un servicio vacío llamado `brotar-qa`.
2. Adjuntá al servicio un volumen en `/data`. Allí se conservan PostgreSQL y los archivos de la revisión.
3. En **Networking**, generá un dominio público para el puerto 8080. En **Variables**, fijá `PORT=8080`, `QA_USER=equipo` y `QA_PASSWORD` con una contraseña aleatoria de al menos 16 caracteres. Compartí esa contraseña con QA por privado. Railway suministra `RAILWAY_PUBLIC_DOMAIN` cuando genera el dominio.
4. Conectá el repositorio y la rama que contiene `railway.toml`. Dejá la raíz del repositorio como directorio de compilación. Railway usa `infra/railway/Dockerfile` y comprueba la disponibilidad en `/healthz`.
5. Esperá a que aparezca el despliegue saludable y probá la dirección HTTPS en una ventana privada.

## Comprobar el acceso

Abrí `/healthz` en el dominio del proyecto. La respuesta esperada es `{"status":"ok","database":"connected"}`. Esto confirma que la API llega a PostgreSQL. En otra ventana privada, visitá `/explorar` y comprobá que aparezca el formulario «Acceso del equipo» antes de mostrar las campañas. Si aparece un error 503, consultá los registros del último despliegue y comprobá el volumen en `/data`, el dominio y las variables de acceso.

## Entregar a QA

- Abrí el dominio, dejá el usuario `equipo` e ingresá la clave privada de QA en el formulario. Pulsá **Entrar a Brotar**. El navegador conserva el acceso durante 12 horas o hasta el reinicio del servicio. Luego iniciá sesión dentro de Brotar con el rol que quieras probar. Las [cuentas de revisión](revision-lideres/Credenciales_Revision.csv) corresponden a este segundo acceso.
- Como patrocinador, entrá en **Explorar proyectos**, abrí una campaña y comprobá que cargue la portada. Creá un aporte y verificá su estado desde el panel de apoyos. Para comprobar la confirmación, iniciá otra sesión con Finanzas.
- Después de un redespliegue con el mismo volumen, volvé a consultar el aporte creado. Conservá el volumen mientras QA utilice la instancia.
- Los pagos son simulados. Usá direcciones y documentos de práctica. El envío a bandejas de correo externas requiere una configuración independiente.

## Disponibilidad

El servicio puede tardar en responder después de un período de inactividad. Al agotarse el crédito, Railway puede detener la instancia. Revisá el consumo en el panel del proyecto y, al terminar el Trial, comprobá que el espacio continúe en Free. [Condiciones del plan gratuito](https://docs.railway.com/pricing/free-plan)
