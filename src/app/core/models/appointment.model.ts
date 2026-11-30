export const APPOINTMENT_STATUSES = ['scheduled', 'completed', 'cancelled', 'no_show', 'awaiting_deposit'] as const;

export type AppointmentStatus = (typeof APPOINTMENT_STATUSES)[number];

export interface AvailabilitySlot {
  starts_at: string;
  /** Quién atiende ese horario; útil cuando se pidió "cualquiera". */
  staff_id?: number | null;
  /** Solo en clases con cupo: lugares que quedan en ese horario. */
  spots_left?: number | null;
}

export interface AppointmentCreate {
  service_id: number;
  /** Opción del servicio elegida (variante). */
  variant?: string | null;
  staff_id: number;
  starts_at: string;
  client_name: string;
  client_phone: string;
  client_email?: string | null;
  notes?: string | null;
  extra_service_ids?: number[];
  /** Segunda parte de la visita: otro horario del mismo día con la misma persona. */
  later_part?: { starts_at: string; service_ids: number[] };
  resource_name?: string | null;
  answers?: string | null;
  use_package?: boolean;
  /** Fotos de referencia para cotizar (data URL, máx. 3). */
  reference_photos?: string[];
  /** Campo trampa contra bots; las personas lo dejan vacío. */
  website?: string | null;
  coupon?: string | null;
}

export interface Appointment {
  id: number;
  client_name: string;
  client_phone: string | null;
  client_email: string | null;
  service_id: number;
  service_name: string;
  staff_id: number;
  staff_name: string;
  starts_at: string;
  /** Cuándo termina (con extras incluidos). */
  ends_at?: string | null;
  status: AppointmentStatus;
  notes?: string | null;
  cancel_token?: string | null;
  deposit_amount?: number | null;
  payment_proof?: string | null;
  quoted_price?: number | null;
  client_confirmed?: boolean;
  price_accepted?: boolean;
  created_at?: string | null;
  resource_name?: string | null;
  extra_label?: string | null;
  answers?: string | null;
  photo_count?: number;
  payment_method?: string | null;
  tip?: number | null;
  /** Cobro dividido: la parte de la cita que se pagó con tarjeta; el resto va en `payment_method`. */
  card_amount?: number | null;
  /** Lo que retuvo la terminal al cobrar (cita y propina). Vacío en cobros anteriores a este dato. */
  card_fee?: number | null;
  /** La propina se pagó con tarjeta aunque la cita fuera en efectivo o transferencia. */
  tip_card?: boolean;
  /** Ya se le entregó la propina a quien la recibió (solo aplica a las de tarjeta y transferencia). */
  tip_delivered?: boolean;
  visit_note?: string | null;
  discount_percent?: number | null;
  /** Premio de regalo de la tarjeta de cliente frecuente, por entregar en esa visita. */
  reward_note?: string | null;
  /** Llegó por la página con "aprobar citas a mano": el horario está apartado, falta el sí de la dueña. */
  needs_approval?: boolean;
  /** El cliente dijo "Ya pagué" con el enlace de pago; falta revisar y aceptar. */
  paid_claim?: boolean;
  /** Quien atendió ya la marcó con "Ya terminé": falta que la dueña o la administradora la cobre. */
  finished?: boolean;
  /** Citas que son partes de una misma visita (varios servicios en dos horarios del mismo día) comparten este valor. */
  visit_group?: string | null;
}

export interface AppointmentQuery {
  start_date?: string;
  end_date?: string;
  staff_id?: number | null;
  service_id?: number | null;
  client_phone?: string | null;
}

export interface AdminAppointmentCreate {
  service_id: number;
  staff_id: number;
  starts_at: string;
  client_name: string;
  client_phone: string;
  client_email?: string | null;
  notes?: string | null;
  quoted_price?: number | null;
  waive_deposit?: boolean;
  /** Anticipo que ya recibió por fuera: la cita nace confirmada con ese monto. */
  deposit_received?: number | null;
  /** Solo si la cita ya pasó: "done" se atendió, "no_show" no llegó. El servidor decide si ya pasó. */
  past_outcome?: 'done' | 'no_show' | null;
  /** Sin celular: se agenda con su usuario en Instagram, Messenger o Facebook (y `client_phone` va vacío). */
  contact_channel?: 'instagram' | 'messenger' | 'facebook' | 'otro';
  contact_handle?: string;
  payment_method?: string | null;
  tip?: number | null;
  card_amount?: number | null;
  tip_on_card?: boolean;
  visit_note?: string | null;
  /** La dueña confirmó que quiere agendar aunque choque con otra cita. */
  allow_overlap?: boolean;
}

export interface AdminAppointmentUpdate {
  service_id: number;
  /** Servicios sumados a esta parte de la visita. Sin mandarlo no se tocan; [] los quita todos. */
  extra_service_ids?: number[];
  staff_id: number;
  starts_at: string;
  client_name: string;
  client_phone: string;
  client_email?: string | null;
  notes?: string | null;
  quoted_price?: number | null;
  /** 'auto' como lo pide el negocio, 'none' sin anticipo, 'received' ya lo recibió (con `deposit_received`). */
  deposit_mode: 'auto' | 'none' | 'received';
  deposit_received?: number | null;
  contact_channel?: 'instagram' | 'messenger' | 'facebook' | 'otro';
  contact_handle?: string;
  allow_overlap?: boolean;
}

/** Una hora ocupada y quién la tiene (el nombre de la cita o "Bloqueado"). */
export interface BusyTime {
  time: string;
  label: string;
}

/** Horas para agendar o editar: libres, ocupadas y, si no hay libres, por qué y el siguiente día libre. */
export interface FreeTimes {
  times: string[];
  busy: BusyTime[];
  reason: string | null;
  note: string | null;
  next_day: string | null;
}

/** Corregir una cita ya cerrada: cómo terminó y lo que se cobró. */
export interface AppointmentCorrection {
  status: 'completed' | 'no_show' | 'cancelled' | 'scheduled';
  final_price?: number | null;
  payment_method?: string | null;
  tip?: number | null;
  card_amount?: number | null;
  tip_on_card?: boolean;
  visit_note?: string | null;
}

/** Una hora en que la persona trabaja un día pasado; `busy` si ya tenía otra cita. */
export interface PastHour {
  time: string;
  busy: boolean;
}

export interface AppointmentStatusUpdate {
  status: AppointmentStatus;
}

/** Otra parte de la misma visita (`GET /appointments/{id}/group`). */
export interface VisitPart {
  id: number;
  service_name: string;
  extra_label: string | null;
  starts_at: string;
  ends_at: string;
  status: string;
  staff_name: string;
}
