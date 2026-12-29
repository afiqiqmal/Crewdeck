// Cancel a reply that no hook has picked up yet → {text, attachments} as it was typed (Edit puts it back in the box).
export default defineEventHandler((event) => {
  requireDashboardOrigin(event)
  const id = String(getRouterParam(event, 'id') ?? '')
  const was = useDb().prepare('SELECT reply_text, reply_files FROM sessions WHERE id = ?').get(id) as { reply_text: string, reply_files: string | null } | undefined
  const r = useDb().prepare('UPDATE sessions SET reply_text = NULL, reply_files = NULL WHERE id = ? AND reply_text IS NOT NULL').run(id)
  if (!r.changes) throw createError({ statusCode: 409, statusMessage: 'Already sent' })
  publishSession(id)
  return { text: was!.reply_text, attachments: was!.reply_files ? JSON.parse(was!.reply_files) : [] }
})
