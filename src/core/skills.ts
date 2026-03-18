import fs from "node:fs";
import path from "node:path";

export interface Skill {
  id: string;
  title: string;
  summary: string;
  content: string;
  sourcePath: string;
}

const SKILL_DIRS = [
  path.resolve("data/skills"),
  path.resolve("data/default/skills"),
];

function parseSkillContent(filePath: string, raw: string): Skill | null {
  const lines = raw.split(/\r?\n/);
  const firstNonEmpty = lines.find((line) => line.trim().length > 0) || "";

  let title = path.basename(filePath, path.extname(filePath));
  if (firstNonEmpty.startsWith("#")) {
    title = firstNonEmpty.replace(/^#+\s*/, "").trim() || title;
  }

  const summaryLine = lines.find((line) => {
    const trimmed = line.trim();
    return trimmed.length > 0 && !trimmed.startsWith("#");
  });

  const summary = summaryLine || `Skill instructions for ${title}`;
  const id = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/(^-|-$)/g, "");

  if (!id) {
    return null;
  }

  return {
    id,
    title,
    summary,
    content: raw,
    sourcePath: filePath,
  };
}

function readSkillFile(filePath: string): Skill | null {
  try {
    const raw = fs.readFileSync(filePath, "utf8");
    if (!raw.trim()) {
      return null;
    }
    return parseSkillContent(filePath, raw);
  } catch {
    return null;
  }
}

export function listSkills(): Skill[] {
  const byId = new Map<string, Skill>();

  for (const dir of SKILL_DIRS) {
    if (!fs.existsSync(dir)) {
      continue;
    }

    const entries = fs.readdirSync(dir, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isFile()) {
        continue;
      }

      const ext = path.extname(entry.name).toLowerCase();
      if (ext !== ".md" && ext !== ".txt") {
        continue;
      }

      const skill = readSkillFile(path.join(dir, entry.name));
      if (!skill) {
        continue;
      }

      if (!byId.has(skill.id)) {
        byId.set(skill.id, skill);
      }
    }
  }

  return Array.from(byId.values()).sort((a, b) => a.id.localeCompare(b.id));
}

export function getSkillsByIds(skillIds: string[] | undefined | null): Skill[] {
  if (!skillIds || skillIds.length === 0) {
    return [];
  }

  const wanted = new Set(
    skillIds
      .map((id) => id.trim().toLowerCase())
      .filter((id) => id.length > 0),
  );

  if (wanted.size === 0) {
    return [];
  }

  return listSkills().filter((skill) => wanted.has(skill.id));
}

export function buildSkillsPrompt(skillIds: string[] | undefined | null): string {
  const skills = getSkillsByIds(skillIds);
  if (skills.length === 0) {
    return "";
  }

  const sections = skills.map(
    (skill) =>
      `### Skill: ${skill.title} (${skill.id})\n${skill.content.trim()}`,
  );

  return [
    "Apply the following selected skills while answering.",
    ...sections,
  ].join("\n\n");
}
