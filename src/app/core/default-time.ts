/**
 * Al abrir "Nueva cita" con el botón, la hora se llena sola (la siguiente de hoy o las 9:00).
 * Si la dueña cambia la fecha sin haber elegido hora, esa hora puesta por la app ya no vale: se borra
 * para que elija una a la vista, en vez de guardar una que nunca vio marcada.
 */
export function timeAfterDateChange(current: string, wasFilledByApp: boolean, pickedByUser: boolean): string {
  return wasFilledByApp && !pickedByUser ? '' : current;
}
