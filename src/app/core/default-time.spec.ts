import { timeAfterDateChange } from './default-time';

describe('timeAfterDateChange', () => {
  it('borra la hora que puso la app si la dueña no eligió ninguna', () => {
    expect(timeAfterDateChange('13:45', true, false)).toBe('');
  });

  it('conserva la hora que la dueña eligió ella misma', () => {
    expect(timeAfterDateChange('13:45', true, true)).toBe('13:45');
  });

  it('conserva la hora cuando venía de tocar un hueco de la agenda o de editar una cita', () => {
    expect(timeAfterDateChange('10:00', false, false)).toBe('10:00');
  });
});
