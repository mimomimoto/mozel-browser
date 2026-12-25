// Issues as the hosts' programs print them (gh, glab, tea, az): the shape every host's are read into, and gh's own.

export interface Issue {
  number: number;
  title: string;
  body: string;
  url: string;
}

/** The issues `gh issue list --json number,title,body,url` printed. */
export function issuesFrom(raw: unknown): Issue[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((item): item is Record<string, unknown> => typeof item === 'object' && item !== null)
    .map((item) => {
      const word = (value: unknown): string => (typeof value === 'string' ? value : '');
      return { number: Number(item['number']), title: word(item['title']), body: word(item['body']), url: word(item['url']) };
    })
    .filter((issue) => Number.isInteger(issue.number) && issue.number > 0);
}
