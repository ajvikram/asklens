// Passes requests for your server's public name on to a model server on this computer, which then sees
// them as local. Ollama refuses other names. It takes only the names from npm run setup and listens on
// this computer only, so put Tailscale Serve or another https front end before it.
//
//   npm run proxy -- 11434        the model server's port; the proxy listens on 8787
//   npm run proxy -- 11434 9000   another port for the proxy
import { readFile } from 'node:fs/promises'
import { createServer, request } from 'node:http'
import { pathToFileURL } from 'node:url'

export function startProxy(target, port, hosts) {
  const server = createServer((req, res) => {
    const name = (req.headers.host ?? '').replace(/:\d+$/, '').toLowerCase()
    if (!hosts.includes(name)) return res.writeHead(403).end(`This proxy is set up for ${hosts.join(', ')}. Run npm run setup.`)
    const { origin, ...headers } = req.headers
    const passed = request({ host: '127.0.0.1', port: target, method: req.method, path: req.url, headers: { ...headers, host: `localhost:${target}` } }, reply => {
      res.writeHead(reply.statusCode, reply.headers)
      reply.pipe(res)
    })
    passed.on('error', e => {
      console.error(`${req.method} ${req.url}: ${e.message}`)
      if (res.headersSent) res.destroy()
      else res.writeHead(502, { 'content-type': 'application/json' }).end(JSON.stringify({ error: { message: `The model server on port ${target} does not answer` } }))
    })
    // Stop on the glasses closes the connection, which should also stop the model
    res.on('close', () => passed.destroy())
    req.pipe(passed)
  })
  return new Promise((resolve, reject) => server.once('error', reject).listen(port, '127.0.0.1', () => resolve(server)))
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [target, port = 8787] = process.argv.slice(2).map(Number)
  if (!target) {
    console.error('Which port is the model server on? For Ollama: npm run proxy -- 11434')
    process.exit(1)
  }
  const { networkHosts } = JSON.parse(await readFile(new URL('../manifest.json', import.meta.url), 'utf8').catch(() => {
    console.error('Run npm run setup first.')
    process.exit(1)
  }))
  await startProxy(target, port, networkHosts)
  console.log(`http://127.0.0.1:${port} -> 127.0.0.1:${target}, for ${networkHosts.join(', ')}`)
}
