#!/usr/bin/env node
import { buildConfig } from './lib/config.mjs'
import { getJson } from './lib/http.mjs'

const config = buildConfig()
const result = await getJson(`${config.urls.metrics}/healthz`)
process.stdout.write(`${JSON.stringify(result, null, 2)}\n`)
if (!result.allHealthy) process.exitCode = 1
