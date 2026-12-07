import 'reflect-metadata'
import {createHash} from 'node:crypto'
import {mkdir, readFile} from 'node:fs/promises'
import {createRequire} from 'node:module'
import {isAbsolute, relative, resolve, sep} from 'node:path'
import pg from 'pg'
import {seedReviewDatabase} from '../review/seed-database.mjs'

const require=createRequire(import.meta.url)
const {readMigrationConfig}=require('../dist/shared/infrastructure/database/migration.config.js')
const {createMigrationDataSource,MIGRATIONS_SCHEMA}=require('../dist/shared/infrastructure/database/migration-data-source.js')
const infra=new URL('../../infra/postgres-v2/',import.meta.url)
const env=process.env
const data=env.BROTAR_DATA_DIR??'/data'
if(!isAbsolute(data)||env.BROTAR_REVIEW_INSTALLATION!=='true'||env.BROTAR_REVIEW_MAILBOX!=='true'||env.DEMO_PAYMENTS_ENABLED!=='true'){
  throw new Error('El arranque requiere una instalación de revisión con volumen persistente, buzón y pagos simulados.')
}
if(env.DB_NAME!=='brotar_db'||env.DB_USER!=='brotar_app'||(env.DB_PASSWORD??'').length<16){
  throw new Error('La configuración de la base de revisión está incompleta.')
}
const config=readMigrationConfig({
  MIGRATION_DB_HOST:env.DB_HOST,MIGRATION_DB_PORT:env.DB_PORT??'5432',MIGRATION_DB_NAME:env.DB_NAME,
  MIGRATION_DB_USER:'postgres',MIGRATION_DB_PASSWORD:env.POSTGRES_PASSWORD
})
const connection={host:config.host,port:config.port,user:config.username,password:config.password,connectionTimeoutMillis:5000}
const sqlFile=async name=>readFile(new URL(name,infra),'utf8')
const grants=['grant-e07.sql','grant-s1-13.sql','grant-s1-15.sql','grant-s1-16.sql','grant-s1-17.sql','grant-s1-18.sql','grant-s1-files.sql','grant-s2-projects.sql','grant-s2-public.sql','grant-s2-santiago.sql','grant-s2-review.sql']
const control=new pg.Client({...connection,database:'postgres'})
const db=new pg.Client({...connection,database:config.database})
await control.connect()
try {
  await control.query('SELECT pg_advisory_lock(912026,1214)')
  const version=Number((await control.query('SHOW server_version_num')).rows[0].server_version_num)
  if(version<180000||version>=190000)throw new Error('Se requiere PostgreSQL 18.')
  if(!(await control.query('SELECT 1 FROM pg_database WHERE datname=$1',[config.database])).rowCount){
    await control.query("CREATE DATABASE brotar_db TEMPLATE template0 ENCODING 'UTF8'")
  }
  await db.connect()
  const {rows:[existing]}=await db.query("SELECT to_regclass('brotar_bootstrap.installation') AS installation,to_regclass('public.app_user') AS users")
  if(!existing.installation){
    const {rowCount}=await db.query("SELECT 1 FROM pg_namespace WHERE nspname NOT IN ('public','information_schema') AND nspname NOT LIKE 'pg_%' UNION ALL SELECT 1 FROM pg_class WHERE relnamespace='public'::regnamespace LIMIT 1")
    if(rowCount)throw new Error('La base existente contiene datos sin identificación de esta instalación. Se preservó intacta.')
    await db.query("BEGIN; CREATE SCHEMA brotar_bootstrap; CREATE TABLE brotar_bootstrap.installation(name text PRIMARY KEY); INSERT INTO brotar_bootstrap.installation VALUES ('brotar-railway-qa'); COMMIT;")
  }else if(!(await db.query("SELECT 1 FROM brotar_bootstrap.installation WHERE name='brotar-railway-qa'")).rowCount){
    throw new Error('Esta instalación pertenece a otro entorno.')
  }
  if(!existing.users){
    const schema=await readFile(new URL('official-schema.sql',infra))
    if(createHash('sha256').update(schema).digest('hex')!=='5b02741f228469b06e3758708d341e63c31fa3039ac664032602fbdb0b72fc88')throw new Error('El SQL oficial no coincide con la línea base.')
    await db.query(schema.toString('utf8'))
  }
  const {rows:[role]}=await db.query("SELECT rolcanlogin,rolsuper,rolcreatedb,rolcreaterole,rolreplication,rolbypassrls FROM pg_roles WHERE rolname='brotar_app'")
  if(!role)await db.query('CREATE ROLE brotar_app LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS')
  else if(!role.rolcanlogin||role.rolsuper||role.rolcreatedb||role.rolcreaterole||role.rolreplication||role.rolbypassrls)throw new Error('El rol de aplicación existente tiene atributos inesperados.')
  const {rows:[alter]}=await db.query("SELECT format('ALTER ROLE brotar_app PASSWORD %L',$1::text) AS statement",[env.DB_PASSWORD])
  await db.query(alter.statement)
  await db.query('GRANT CONNECT ON DATABASE brotar_db TO brotar_app; GRANT USAGE ON SCHEMA public TO brotar_app; GRANT SELECT,INSERT,UPDATE,DELETE ON public.app_user, public.user_profile TO brotar_app; GRANT SELECT,INSERT,UPDATE ON public.user_token TO brotar_app;')
  for(const file of grants)await db.query(await sqlFile(file))
  await db.query('CREATE SCHEMA IF NOT EXISTS '+MIGRATIONS_SCHEMA)
  const source=createMigrationDataSource(config)
  await source.initialize()
  try {
    const applied=await source.runMigrations({transaction:'each'})
    console.log('Migraciones aplicadas en este arranque:',applied.length)
  } finally {await source.destroy()}
  for(const file of grants.filter(name=>name.startsWith('grant-s2-')))await db.query(await sqlFile(file))

  const origin='http://127.0.0.1:5173'
  const appEnv={
    HOST:'127.0.0.1',PORT:'3000',PUBLIC_WEB_ORIGIN:origin,CORS_ORIGINS:origin,DATABASE_ENABLED:'true',
    DB_SSL:'false',DB_HOST:config.host,DB_PORT:String(config.port),DB_NAME:config.database,DB_USER:'brotar_app',DB_PASSWORD:env.DB_PASSWORD,
    FILE_STORAGE_DIR:env.FILE_STORAGE_DIR??resolve(data,'files'),BROTAR_REVIEW_MAIL_DIR:env.BROTAR_REVIEW_MAIL_DIR??resolve(data,'mail'),
    CAMPAIGN_ADMIN_PUBLICATION_ENABLED:'true',PASSWORD_RESET_LOCAL_FILE:'false'
  }
  for(const dir of [appEnv.FILE_STORAGE_DIR,appEnv.BROTAR_REVIEW_MAIL_DIR])await mkdir(dir,{recursive:true,mode:0o700})
  await seedReviewDatabase({
    client:new pg.Client({...connection,database:config.database}),appEnv,
    options:{project:'brotar-revision-railway',origin,dbPort:config.port,apiPort:3000,webPort:5173},
    manifestDirectory:resolve(data,'review')
  })
  const {rows:[counts]}=await db.query("SELECT jsonb_array_length(manifest->'accounts') AS accounts,jsonb_array_length(manifest->'scenarios') AS scenarios FROM brotar_review.dataset WHERE name='leaders' AND status='COMPLETE'")
  if(counts?.accounts!==18||counts.scenarios!==20)throw new Error('La preparación no contiene las 18 cuentas y los 20 escenarios esperados.')
  const {rows:files}=await db.query(`SELECT storage_key,size_bytes,checksum FROM public.file_asset
    WHERE deleted_at IS NULL AND uploaded_by IN (
      SELECT (a->>'id')::uuid FROM brotar_review.dataset d, jsonb_array_elements(d.manifest->'accounts') a
      WHERE d.name='leaders'
    )`)
  for(const file of files){
    const target=resolve(appEnv.FILE_STORAGE_DIR,file.storage_key)
    const entry=relative(appEnv.FILE_STORAGE_DIR,target)
    if(!entry||entry==='..'||entry.startsWith('..'+sep)||isAbsolute(entry))throw new Error('Referencia de archivo fuera del almacén de revisión.')
    const bytes=await readFile(target)
    if(bytes.length!==Number(file.size_bytes)||createHash('sha256').update(bytes).digest('hex')!==file.checksum)throw new Error('No coincide la integridad del adjunto '+file.storage_key)
  }
  console.log('Revisión preparada con 18 cuentas, 20 escenarios y '+files.length+' archivos íntegros.')
} finally {
  await db.end()
  await control.end()
}
