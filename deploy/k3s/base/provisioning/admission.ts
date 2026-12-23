import { readFileSync } from 'node:fs'
import { createServer, get } from 'node:https'
import type { IncomingMessage } from 'node:http'
import { admit } from './admission-policy.ts'
import { parse, requireCondition as ensure, type Resource } from './inventory.ts'

const account = '/var/run/secrets/kubernetes.io/serviceaccount/'
const root = '/etc/astro-provisioning/'
const template = parse(readFileSync(root + 'template.json', 'utf8'))
const origins = parse(readFileSync(root + 'origins.json', 'utf8'))

async function readJson(incoming: IncomingMessage) {
  let size = 0
  const data: Buffer[] = []
  for await (const chunk of incoming) {
    size += chunk.length
    ensure(size <= 2_000_000)
    data.push(chunk)
  }
  return parse(Buffer.concat(data).toString('utf8'))
}
async function readKubernetes(path: string): Promise<Resource> {
  const hostname = process.env.KUBERNETES_SERVICE_HOST
  ensure(hostname)
  const response = await new Promise<IncomingMessage>((resolve, reject) => {
    get(
      {
        hostname,
        path,
        port: 443,
        ca: readFileSync(account + 'ca.crt'),
        headers: { Authorization: 'Bearer ' + readFileSync(account + 'token', 'utf8').trim() },
        signal: AbortSignal.timeout(2000),
      },
      resolve,
    ).on('error', reject)
  })
  if (response.statusCode !== 200) {
    response.destroy()
    throw Error('Kubernetes read failed')
  }
  const obj = await readJson(response)
  ensure(obj.metadata && !obj.metadata.deletionTimestamp)
  return obj
}

const server = createServer(
  {
    cert: readFileSync('/tls/tls.crt'),
    key: readFileSync('/tls/tls.key'),
    requestTimeout: 7000,
    headersTimeout: 5000,
  },
  async (req, res) => {
    try {
      ensure(req.method === 'POST' && req.url?.split('?')[0] === '/verify')
      const { request } = await readJson(req)
      ensure(typeof request.uid === 'string' && request.uid)
      const response: Resource = { uid: request.uid, allowed: false }
      try {
        await admit(request, template, origins, readKubernetes)
        response.allowed = true
      } catch {
        response.status = { message: 'Unapproved provisioning resource or unavailable binding' }
      }
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ apiVersion: 'admission.k8s.io/v1', kind: 'AdmissionReview', response }))
    } catch {
      res.writeHead(400)
      res.end()
    }
  },
)
server.listen(9443, '0.0.0.0')
