// React onChange follows every input event for color and range controls.
// Use the native change event to persist only a committed value.
export function commitInput(commit: (field: HTMLInputElement) => void) {
  return (field: HTMLInputElement | null) => {
    if (!field) return;
    const change = () => commit(field);
    field.addEventListener('change', change);
    return () => field.removeEventListener('change', change);
  };
}
