import { Hono } from 'hono'
import { listSkills } from '../../../core/skills.js'

export function createSkillsRoutes() {
  const app = new Hono()

  app.get('/', (c) => {
    const skills = listSkills().map((skill) => ({
      id: skill.id,
      title: skill.title,
      summary: skill.summary,
    }))

    return c.json({ skills })
  })

  return app
}
