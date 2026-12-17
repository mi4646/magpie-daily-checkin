// Magpie's Bun host loads this module and asks for the page service. The
// service lives in this host process and stops with the plugin.
import { startService } from "./service.mjs"

// Magpie serves the page after waiting at most 7s for this hook, so it must
// not wait forever on a port another host still owns.
const LOAD_WAIT_MS = 6000

let started = null

export default {
  id: "magpie-daily-checkin",
  server: async (input, options = {}) => {
    if (!started) {
      started = startService({
        port: Number(options?.port),
        dataDir: options?.dataDir,
        configDir: input?.directory,
        browser: options?.browser,
      }).catch((error) => {
        started = null
        throw error
      })
    }
    await Promise.race([
      started,
      new Promise((resolve) => {
        const timer = setTimeout(resolve, LOAD_WAIT_MS)
        timer.unref?.()
      }),
    ])
    return {}
  },
}
