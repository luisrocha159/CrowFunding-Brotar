import {seedReviewDatabase} from '../review/seed-database.mjs'
import pg from 'pg'
import {execFileSync} from 'node:child_process'
import {readFileSync} from 'node:fs'
import {resolve,dirname} from 'node:path'
import {fileURLToPath} from 'node:url'
import {parseEnv} from 'node:util'
import {localConfiguration,verifyContainer} from './grant-local-admin.mjs'
import {verifyReviewCopy} from '../../scripts/review-config.mjs'

const root=resolve(dirname(fileURLToPath(import.meta.url)),'../..'),backend=resolve(root,'backend')
const appEnv=parseEnv(readFileSync(resolve(backend,'.env'),'utf8'))
const options=JSON.parse(readFileSync(resolve(backend,'private/review-installation.json'),'utf8'))
verifyReviewCopy(root,options)
if(appEnv.BROTAR_REVIEW_INSTALLATION!=='true'||appEnv.BROTAR_REVIEW_MAILBOX!=='true'||appEnv.DEMO_PAYMENTS_ENABLED!=='true')throw new Error('Solo se carga en una instalación dedicada de revisión con simulador y buzón privado.')
const admin=parseEnv(readFileSync(resolve(root,'infra/postgres-v2/.env'),'utf8')),config=localConfiguration(admin,appEnv)
if(!/^brotar-revision(?:-|$)/.test(config.project)||config.project!==options.project)throw new Error('El proyecto Docker no es el dedicado a revisión.')
const container=execFileSync('docker',['compose','-p',config.project,'--env-file',resolve(root,'infra/postgres-v2/.env'),'-f',resolve(root,'infra/postgres-v2/compose.yaml'),'ps','-q','postgres'],{encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim()
verifyContainer(JSON.parse(execFileSync('docker',['inspect','--format','{{json .}}',container],{encoding:'utf8',stdio:['ignore','pipe','pipe']})),config)
const client=new pg.Client({host:'127.0.0.1',port:config.port,user:'postgres',password:admin.POSTGRES_PASSWORD,database:'brotar_db',connectionTimeoutMillis:5000})
try {
  await seedReviewDatabase({client,appEnv,options,manifestDirectory:resolve(backend,'private')})
} catch(error){console.error(error.message);process.exitCode=1}
