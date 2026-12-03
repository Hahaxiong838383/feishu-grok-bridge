export function validAgyTenantId(value) {
  return typeof value === 'string' && value.length <= 62 &&
    /^(?:u-[A-Za-z0-9_-]+|[a-z0-9]+(?:\.[a-z0-9]+)+)$/.test(value)
}
