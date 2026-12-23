import { mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { defineConfig, type Plugin } from 'vite'

/**
 * Lets the map editor save straight into the project while the dev server runs.
 *
 * A saved map lives in public/maps/<key>.json, so it ships with the game and
 * both sides of a 1v1 fight over exactly the same cars and walls. Only the
 * game's own pages can write: the custom header cannot be sent cross-site.
 */
function mapStore(): Plugin {
  let root = '.'
  /** The places somebody has drawn, so the game need not ask about every one of them. */
  const drawn = async () => JSON.stringify(
    (await readdir(resolve(root, 'public', 'maps')).catch(() => [] as string[]))
      .filter((f) => f.endsWith('.json') && !/^(heights-.*|places|shortlist|index)\.json$/.test(f))
      .map((f) => f.slice(0, -5)),
  )
  return {
    name: 'map-store',
    configResolved(c) { root = c.root },
    async generateBundle() {
      this.emitFile({ type: 'asset', fileName: 'maps/index.json', source: await drawn() })
    },
    configureServer(server) {
      // Vite lists public/ once at startup, so a map saved a second ago would not
      // exist until a restart. Read them from disk instead.
      server.middlewares.use('/maps/', async (req, res) => {
        const key = /^\/([a-z0-9-]{1,60})\.json(\?|$)/.exec(req.url ?? '')?.[1]
        res.setHeader('Cache-Control', 'no-store')
        try {
          if (!key) throw new Error('bad name')
          if (key === 'index') {
            res.setHeader('Content-Type', 'application/json')
            res.end(await drawn())
            return
          }
          const text = await readFile(resolve(server.config.root, 'public', 'maps', `${key}.json`), 'utf8')
          res.setHeader('Content-Type', 'application/json')
          res.end(text)
        } catch {
          // Not marked yet is a normal answer, not an error.
          res.setHeader('Content-Type', 'application/json')
          res.end('null')
        }
      })
      server.middlewares.use('/api/maps/', (req, res) => {
        const reply = (code: number, body: object) => {
          res.statusCode = code
          res.setHeader('Content-Type', 'application/json')
          res.end(JSON.stringify(body))
        }
        const key = (req.url ?? '').replace(/^\//, '').split('?')[0]
        if (req.method !== 'POST' || !/^[a-z0-9-]{1,60}$/.test(key)) return reply(400, { error: 'bad request' })
        if (req.headers['x-overwatch'] !== 'editor') return reply(403, { error: 'forbidden' })

        const chunks: Buffer[] = []
        let size = 0
        req.on('data', (c: Buffer) => {
          size += c.length
          if (size > 4_000_000) { reply(413, { error: 'too large' }); req.destroy(); return }
          chunks.push(c)
        })
        req.on('end', async () => {
          try {
            const data = JSON.parse(Buffer.concat(chunks).toString('utf8'))
            const dir = resolve(server.config.root, 'public', 'maps')
            await mkdir(dir, { recursive: true })
            await writeFile(resolve(dir, `${key}.json`), JSON.stringify(data, null, 1))
            reply(200, { ok: true })
          } catch {
            reply(400, { error: 'not saved' })
          }
        })
      })
    },
  }
}

/** Keeps a record of every mission in games/, on this computer only. */
function gameStore(): Plugin {
  return {
    name: 'game-store',
    configureServer(server) {
      server.middlewares.use('/api/games/', (req, res) => {
        const reply = (code: number) => { res.statusCode = code; res.end() }
        const name = (req.url ?? '').replace(/^\//, '').split('?')[0]
        if (req.method !== 'POST' || !/^[a-z0-9-]{1,60}$/.test(name)) return reply(400)
        if (req.headers['x-overwatch'] !== 'editor') return reply(403)
        const chunks: Buffer[] = []
        let size = 0
        req.on('data', (c: Buffer) => {
          size += c.length
          if (size > 8_000_000) { reply(413); req.destroy(); return }
          chunks.push(c)
        })
        req.on('end', async () => {
          try {
            const text = Buffer.concat(chunks).toString('utf8')
            JSON.parse(text)
            const dir = resolve(server.config.root, 'games')
            await mkdir(dir, { recursive: true })
            await writeFile(resolve(dir, `${name}.json`), text)
            reply(200)
          } catch { reply(400) }
        })
      })
    },
  }
}

/** When the game's own code last changed, so an open page can tell it has gone old. */
function codeAge(): Plugin {
  return {
    name: 'code-age',
    configureServer(server) {
      server.middlewares.use('/api/version', async (_req, res) => {
        const root = server.config.root
        const files = (await readdir(resolve(root, 'src'), { recursive: true, withFileTypes: true }).catch(() => []))
          .filter((f) => f.isFile()).map((f) => resolve(f.parentPath, f.name))
        const times = await Promise.all([...files, resolve(root, 'index.html')].map((f) => stat(f).then((s) => s.mtimeMs, () => 0)))
        res.setHeader('Cache-Control', 'no-store')
        res.end(String(Math.round(Math.max(0, ...times))))
      })
    },
  }
}

export default defineConfig({
  // No live reload: a file changing must never restart the mission somebody is playing.
  server: { port: 5178, strictPort: false, hmr: false, watch: { ignored: ['**/public/maps/**', '**/games/**'] } },
  plugins: [mapStore(), gameStore(), codeAge()],
})
