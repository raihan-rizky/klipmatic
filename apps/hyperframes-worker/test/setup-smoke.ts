import postgres from 'postgres'
import { readFile } from 'node:fs/promises'
import { S3Client, HeadBucketCommand, CreateBucketCommand, PutBucketCorsCommand } from '@aws-sdk/client-s3'

const database = new URL(process.env.DATABASE_URL!)
if (!['127.0.0.1', 'localhost'].includes(database.hostname) || !/^\/hf_smoke_[a-z0-9]+$/.test(database.pathname)) throw new Error('Use an explicitly named, local isolated smoke database.')
const name = database.pathname.slice(1)
const adminUrl = new URL(database)
adminUrl.pathname = '/postgres'
const admin = postgres(adminUrl.toString(), { max: 1 })
if (!(await admin`select 1 from pg_database where datname = ${name}`).length) await admin.unsafe(`create database "${name}"`)
await admin.end()
const sql = postgres(database.toString(), { max: 1, onnotice: () => {} })
const [state] = await sql`select to_regclass('public.hyperframe_projects') as table_name`
if (!state!.table_name) {
  const paths = ['sql/000_auth_shim.sql', ...['0000_init', '0001_media_assets', '0002_candidate_previews', '0003_candidate_preview_renders', '0004_source_provenance', '0005_segment_provenance', '0006_hyperframes'].map(name => `migrations/${name}.sql`)]
  const scripts = await Promise.all(paths.map(path => readFile(new URL(`../../../packages/db/${path}`, import.meta.url), 'utf8')))
  await sql.unsafe(scripts.join('\n'))
}
await sql.end()
const storage = new S3Client({ endpoint: process.env.R2_ENDPOINT, forcePathStyle: true, region: 'us-east-1', credentials: { accessKeyId: process.env.R2_ACCESS_KEY_ID!, secretAccessKey: process.env.R2_SECRET_ACCESS_KEY! } })
const Bucket = process.env.R2_BUCKET!
if (Bucket !== 'hyperframes-smoke') throw new Error('Use the isolated smoke bucket.')
try { await storage.send(new HeadBucketCommand({ Bucket })) } catch (error) { if ((error as any)?.$metadata?.httpStatusCode !== 404) throw error; await storage.send(new CreateBucketCommand({ Bucket })) }
await storage.send(new PutBucketCorsCommand({ Bucket, CORSConfiguration: { CORSRules: [{ AllowedOrigins: [process.env.HYPERFRAMES_APP_ORIGIN!], AllowedMethods: ['GET', 'HEAD', 'PUT'], AllowedHeaders: ['*'], ExposeHeaders: ['ETag', 'Content-Range', 'Content-Length'] }] } })).catch(error => { if ((error as any)?.name !== 'NotImplemented') throw error })
console.log(JSON.stringify({ database: name, bucket: Bucket, ready: true }))
