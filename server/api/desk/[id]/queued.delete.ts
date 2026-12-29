// Take back a message Claude has not read yet (?key= its key in `desk.queued`) → {text, attachments} as it was typed.
export default defineEventHandler((event) => {
  requireDashboardOrigin(event)
  return takeBackDesk(String(getRouterParam(event, 'id')), String(getQuery(event).key ?? ''))
})
