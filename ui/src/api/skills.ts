export interface SkillInfo {
  id: string
  title: string
  summary: string
}

export const skillsApi = {
  async list(): Promise<{ skills: SkillInfo[] }> {
    const res = await fetch('/api/skills')
    if (!res.ok) throw new Error('Failed to load skills')
    return res.json()
  },
}
