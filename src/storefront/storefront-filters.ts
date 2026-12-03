export function brandLabel(value: string) {
  return value.trim().replace(/\s+/gu, ' ');
}
export function brandKey(value: string) {
  return brandLabel(value).toLocaleLowerCase('pt-BR');
}
export function catalogBrands(rows: Array<{ brand: string | null }>) {
  const groups = new Map<
    string,
    { value: string; label: string; variants: string[] }
  >();
  for (const row of rows) {
    if (!row.brand) continue;
    const label = brandLabel(row.brand);
    if (!label) continue;
    const value = brandKey(label);
    const group = groups.get(value) || { value, label, variants: [] };
    group.variants.push(row.brand);
    groups.set(value, group);
  }
  return [...groups.values()].sort((a, b) =>
    a.label.localeCompare(b.label, 'pt-BR'),
  );
}
