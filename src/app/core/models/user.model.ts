export const USER_ROLES = ['owner', 'admin', 'staff', 'client', 'super_admin'] as const;

export type UserRole = (typeof USER_ROLES)[number];

/** Profile returned by the API. The session cookie is never stored here. */
export interface CurrentUser {
  id: string;
  email: string;
  fullName: string;
  role: UserRole;
  tenantId: string;
  businessName?: string;
  slug?: string | null;
  /** Entró con una contraseña temporal: debe elegir la suya antes de usar el panel. */
  must_change_password?: boolean;
  /** Zona horaria del negocio (por ejemplo America/Mexico_City). */
  timezone?: string | null;
}

/** Estado del registro: cerrado (solo con invitación) o abierto, y los datos de la solicitud si la invitación es válida. */
export interface InvitationInfo {
  invite_only: boolean;
  valid: boolean;
  name: string | null;
  email: string | null;
  phone: string | null;
  business_name: string | null;
  kind: string | null;
}

export interface LoginRequest {
  email: string;
  password: string;
  /** "Mantener mi sesión iniciada": la sesión dura 30 días en lugar de 1. */
  remember?: boolean;
}

export interface RegisterRequest {
  fullName: string;
  email: string;
  password: string;
  businessName: string;
  phone: string;
  businessKind?: string | null;
  address?: string | null;
  instagram?: string | null;
  acceptTerms: boolean;
  usesCommissions?: boolean;
  timezone?: string | null;
  /** Código de la invitación a la beta (viene en el enlace del correo). */
  invitation?: string | null;
}
