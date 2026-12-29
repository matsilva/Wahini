import { Context } from 'effect'
import { Tool } from 'effect/ai'
import { describe, expect, it } from 'vitest'

import { AgentKeysGroup, AudeticApi, StudioGroup } from '../shared/api'
import { bearerToken } from './auth'
import { ArtistTools, otherToolCoverage, studioToolCoverage } from './mcp'

const toolNames = new Set(Object.keys(ArtistTools.tools))

describe('MCP tool coverage', () => {
  it('maps every StudioGroup endpoint to existing tools', () => {
    const endpointNames = Object.keys(StudioGroup.endpoints)
    expect(endpointNames.length).toBeGreaterThan(0)
    for (const name of endpointNames) {
      const tools: ReadonlyArray<string> | undefined = Object.entries(
        studioToolCoverage,
      ).find(([key]) => key === name)?.[1]
      expect(tools, `StudioGroup.${name} has no MCP tool`).toBeDefined()
      expect(
        tools?.length,
        `StudioGroup.${name} has no MCP tool`,
      ).toBeGreaterThan(0)
      for (const tool of tools ?? []) {
        expect(
          toolNames.has(tool),
          `${name} maps to missing tool ${tool}`,
        ).toBe(true)
      }
    }
  })

  it('covers the audio routes and the public catalog', () => {
    for (const [route, tools] of Object.entries(otherToolCoverage)) {
      expect(tools.length, route).toBeGreaterThan(0)
      for (const tool of tools) {
        expect(
          toolNames.has(tool),
          `${route} maps to missing tool ${tool}`,
        ).toBe(true)
      }
    }
  })

  it('maps no endpoint that no longer exists', () => {
    const endpointNames = new Set(Object.keys(StudioGroup.endpoints))
    for (const name of Object.keys(studioToolCoverage)) {
      expect(endpointNames.has(name), name).toBe(true)
    }
  })

  it('leaves no tool unmapped', () => {
    const mapped = new Set<string>(
      [
        ...Object.values(studioToolCoverage),
        ...Object.values(otherToolCoverage),
      ].flat(),
    )
    for (const tool of toolNames) {
      expect(mapped.has(tool), `${tool} covers no capability`).toBe(true)
    }
  })

  it('keeps agent key management out of MCP', () => {
    expect(Object.keys(AudeticApi.groups)).toContain(AgentKeysGroup.identifier)
    for (const tool of toolNames) {
      expect(tool).not.toMatch(/key/)
    }
  })
})

describe('MCP tool hints', () => {
  const hints = (name: string) => {
    const tool = Object.values(ArtistTools.tools).find(
      tool => tool.name === name,
    )
    if (tool === undefined) {
      throw new Error(`missing tool ${name}`)
    }
    return {
      readOnly: Context.get(tool.annotations, Tool.Readonly),
      destructive: Context.get(tool.annotations, Tool.Destructive),
    }
  }

  it('marks reads read-only and deletes destructive', () => {
    expect(hints('list_songs')).toEqual({ readOnly: true, destructive: false })
    expect(hints('save_lyrics')).toEqual({
      readOnly: false,
      destructive: false,
    })
    expect(hints('delete_song')).toEqual({ readOnly: false, destructive: true })
    expect(hints('delete_take')).toEqual({ readOnly: false, destructive: true })
    expect(hints('export_fans')).toEqual({ readOnly: true, destructive: false })
    expect(hints('update_profile')).toEqual({
      readOnly: false,
      destructive: false,
    })
    expect(hints('remove_profile_photo')).toEqual({
      readOnly: false,
      destructive: true,
    })
    expect(hints('set_profile_photo_from_url')).toEqual({
      readOnly: false,
      destructive: true,
    })
  })
})

describe('bearerToken', () => {
  it('reads Bearer tokens and bare agent keys', () => {
    expect(bearerToken('Bearer aud_abc')).toEqual(
      expect.objectContaining({ value: 'aud_abc' }),
    )
    expect(bearerToken('bearer   aud_abc ')).toEqual(
      expect.objectContaining({ value: 'aud_abc' }),
    )
    expect(bearerToken('aud_abc')).toEqual(
      expect.objectContaining({ value: 'aud_abc' }),
    )
    expect(bearerToken('Basic dXNlcjpwYXNz')._tag).toBe('None')
    expect(bearerToken('something-else')._tag).toBe('None')
    expect(bearerToken(null)._tag).toBe('None')
  })
})
