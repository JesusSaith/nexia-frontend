import { spotsLabel } from '@core/spots';
import { MatIconModule } from '@angular/material/icon';
import { hora12 } from '@core/hours';
import { SEARCH_FROM, matchesQuery } from '@core/service-search';
import { bookingShareText } from '@core/booking-share';
import { LoadFailure, loadFailure, missing } from '@core/load-failure';
import { phoneLabel, telLink } from '@core/phone-label';
import { usefulDescription } from '@core/service-card';
import { scrollBehavior } from '@core/motion';
import { liveTick } from '@core/live-tick';
import { FAVORITES_KEY, clearFavorites, favoritesFirst, favoritesFor, toggleFavorite } from '@core/favorites';
import { LAST_BOOKING_KEY, LastBooking, lastBookingFor, repeatable, withLastBooking, withoutLastBooking } from '@core/last-booking';
import { LoyaltyCardComponent } from '@shared/components/loyalty-card/loyalty-card';
import { Stepper } from '@shared/components/stepper/stepper';
import { NgTemplateOutlet } from '@angular/common';
import { HttpErrorResponse } from '@angular/common/http';
import { ButtonShape, FONT_STACKS, FontStyle, SHAPE_RADIUS, readableOn, textOn } from '@core/theme';
import { Component, DestroyRef, HostListener, computed, inject, signal } from '@angular/core';
import { takeUntilDestroyed, toSignal } from '@angular/core/rxjs-interop';
import {
  AbstractControl,
  FormControl,
  FormGroup,
  ReactiveFormsModule,
  ValidationErrors,
  Validators,
} from '@angular/forms';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { forkJoin, of } from 'rxjs';
import { catchError, map } from 'rxjs/operators';

import { businessWords } from '@core/business-words';
import { depositPolicyText } from '@core/deposit-policy';
import { nearestSlots } from '@core/nearest-slots';
import { methodsSentence } from '@core/payment-methods';
// FUTURE_PHASE_SPEI: import { SpeiCheckComponent } from '@shared/components/spei-check/spei-check';
import { closureOn, closureSpan, liveOffer, nextClosure, noteOf } from '@core/shop-note';
import { Appointment, AvailabilitySlot } from '@core/models/appointment.model';
import { BusinessBrand, PublicService, PublicStaff } from '@core/models/business.model';
import { BookingService } from '@core/services/booking.service';
import { formatMinutes, minutesBetween } from '@core/appointment-summary';
import { whatsappLink } from '@core/message-templates';
import { Review } from '@core/models/review.model';
import { ReviewsService } from '@core/services/reviews.service';
import { PickFieldComponent } from '@shared/components/when-field/when-field';
import { PlaceMap } from '@shared/components/place-map/place-map';
import { CalendarEvent, downloadIcs, googleCalendarUrl } from '@core/calendar';
import { canNavigate, googleMapsUrl } from '@core/maps';
import { planOf, rewardPercent, type LoyaltyStep } from '@core/loyalty';

/** Desde cuántos servicios se fijan la búsqueda y las categorías arriba. */
const STICKY_FROM = 12;

const STEPS = [
  { id: 1, label: 'Servicio' },
  { id: 2, label: 'Horario' },
  { id: 3, label: 'Datos' },
] as const;

const FALLBACK_COLOR = '#E11D48';
const CLIENT_KEY = 'nexia-booking-client';
/** Citas reservadas desde este dispositivo: [{ token, slug, starts_at }]. */
const MINE_KEY = 'nexia-my-appointments';

interface SavedVisit {
  token: string;
  slug: string;
  starts_at: string;
}

interface UpcomingVisit extends SavedVisit {
  service_name: string;
  staff_name: string;
  status: string;
}

/** Teléfono de 10 dígitos, con espacios, guiones, paréntesis o la lada 52 / +52 / +521 (lo mismo que acepta la API: `ten_digit_phone`). */
function phoneDigits(control: AbstractControl): ValidationErrors | null {
  const digits = String(control.value ?? '').replace(/\D/g, '');
  const ok = digits.length === 10 || (digits.length === 12 && digits.startsWith('52')) || (digits.length === 13 && digits.startsWith('521'));
  return !control.value || ok ? null : { phone: true };
}

/** Un nombre de puros espacios cuenta como vacío. */
function notBlank(control: AbstractControl): ValidationErrors | null {
  return String(control.value ?? '').trim() ? null : { required: true };
}

@Component({
  selector: 'app-booking',
  imports: [
    LoyaltyCardComponent,
    // FUTURE_PHASE_SPEI: SpeiCheckComponent,
    NgTemplateOutlet,
    ReactiveFormsModule,
    MatIconModule,
    PickFieldComponent,
    PlaceMap,
    RouterLink,
    Stepper,
  ],
  templateUrl: './booking.html',
  styleUrl: './booking.css',
  host: {
    '[style.--booking-primary]': 'primaryColor()',
    '[style.--page-canvas]': 'canvasColor()',
    '[style.--booking-on]': 'onPrimary()',
    '[style.--booking-ink]': 'inkColor()',
    '[style.--booking-accent]': 'accentColor()',
    '[style.--booking-radius]': 'buttonRadius()',
    '[style.font-family]': 'fontFamily()',
    '[class.fill-outline]': "brand()?.button_fill === 'outline'",
    '[class.shape-custom]': "(brand()?.button_shape || 'pill') !== 'pill'",
  },
})
export class Booking {
  private readonly bookingApi = inject(BookingService);
  private readonly reviewsApi = inject(ReviewsService);
  private readonly destroyRef = inject(DestroyRef);
  private readonly route = inject(ActivatedRoute);
  private readonly currency = new Intl.NumberFormat('es-MX', {
    style: 'currency',
    currency: 'MXN',
  });
  private readonly currencyWhole = new Intl.NumberFormat('es-MX', {
    style: 'currency',
    currency: 'MXN',
    maximumFractionDigits: 0,
  });
  private readonly timeFormat = new Intl.DateTimeFormat('es-MX', {
    hour: 'numeric',
    minute: '2-digit',
  });
  private readonly dateFormat = new Intl.DateTimeFormat('es-MX', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
  });
  private slotsRequest = 0;

  protected readonly steps = STEPS;
  protected readonly categories = computed(() => {
    const names = new Set<string>();
    for (const service of this.services()) {
      if (!this.isServed(service)) {
        continue;
      }
      const name = service.category?.trim();
      if (name) {
        names.add(name);
      }
    }
    return [...names].sort((a, b) => a.localeCompare(b, 'es'));
  });
  protected readonly spotsLabel = spotsLabel;
  protected readonly serviceQuery = signal('');
  protected readonly searchable = computed(() => this.services().length > SEARCH_FROM);
  /** Con más de 12 servicios la lista es larga: búsqueda y categorías se quedan fijas arriba al bajar. */
  protected readonly stickyBar = computed(() => this.services().length > STICKY_FROM);
  protected readonly visibleServices = computed(() => {
    const name = this.categoryFilter();
    const query = this.searchable() ? this.serviceQuery() : '';
    const rows = this.services().filter((service) => this.isServed(service) && matchesQuery(service, query));
    return name ? rows.filter((service) => service.category === name) : rows;
  });
  /** Alguien lo realiza. Un servicio que nadie atiende no se ofrece: el cliente no podría avanzar. */
  private isServed(service: PublicService): boolean {
    const members = this.staff();
    return !members.length || members.some((member) => (member.service_ids ?? []).includes(service.id));
  }
  protected readonly slug =
    this.route.snapshot.paramMap.get('businessSlug') ??
    this.route.parent?.snapshot.paramMap.get('businessSlug') ??
    '';
  protected readonly minDate = todayInputValue();

  /** Servicios y personas que marcó como favoritos en este negocio (solo en su navegador). */
  protected readonly favorites = signal(favoritesFor(Booking.readFavorites(), this.slug));
  /** Los favoritos que siguen disponibles, para el atajo de arriba del Paso 1. */
  protected readonly favoriteServices = computed(() => this.services().filter((service) => this.isServed(service) && !service.is_hold && this.favorites().services.includes(service.id)));

  protected readonly step = signal(1);
  protected readonly reached = signal(1);
  protected readonly brand = signal<BusinessBrand | null>(null);
  /** Qué pasa con el anticipo si cancela, dicho antes de pagar. */
  protected readonly depositPolicy = computed(() => depositPolicyText(this.brand()?.deposit_cancel_policy, this.brand()?.cancel_hours));
  /** Hay punto en el mapa o dirección: se ofrece "Cómo llegar". */
  protected readonly hasPlace = computed(() => canNavigate(this.brand()));
  /** El mapa del encabezado se carga solo al abrirlo, para no frenar la página. */
  /** Qué panel del encabezado está abierto: fotos y opiniones, o el mapa. */
  protected readonly panel = signal<'info' | 'map' | null>(null);
  protected readonly phoneLabel = phoneLabel;
  protected readonly telLink = telLink;
  protected readonly usefulDescription = usefulDescription;

  protected togglePanel(name: 'info' | 'map'): void {
    this.panel.set(this.panel() === name ? null : name);
  }
  protected readonly petName = signal('');
  protected readonly copy = computed(() => businessWords(this.brand()?.staff_label));
  protected readonly opinions = signal<Review[]>([]);
  /** Promedio general de las reseñas públicas del negocio (no hay calificación por colaboradora). */
  protected readonly rating = computed(() => {
    const rows = this.opinions().filter((review) => review.rating >= 1 && review.rating <= 5);
    if (!rows.length) {
      return null;
    }
    const average = rows.reduce((sum, review) => sum + review.rating, 0) / rows.length;
    return { average, label: average.toFixed(1), count: rows.length, filled: Math.round(average) };
  });
  /** Próximas citas reservadas desde este dispositivo para este negocio. */
  protected readonly upcoming = signal<UpcomingVisit[]>([]);
  protected readonly couponOpen = signal(false);
  protected readonly coupon = signal('');
  /** Porcentaje del cupón según el backend (informativo; el descuento final se decide al reservar). */
  protected readonly couponPercent = signal<number | null>(null);
  protected readonly couponChecked = signal('');
  protected readonly couponError = signal<string | null>(null);
  /** Premio de la tarjeta que tocaría en la próxima visita (lo decide el backend). */
  protected readonly loyaltyReward = signal<LoyaltyStep | null>(null);
  /** Descuento del premio para el servicio elegido: el servicio gratis solo aplica a su servicio. */
  protected readonly loyaltyPercent = computed<number | null>(() => rewardPercent(this.loyaltyReward(), this.selectedService()?.id ?? null) || null);
  protected readonly loyaltyPlan = computed(() => planOf(this.brand()));
  protected readonly serviceNames = computed(() => Object.fromEntries(this.services().map((service) => [service.id, service.name])));
  /** Visitas cobradas y citas en pie del teléfono: lo que cuenta la tarjeta. */
  protected readonly loyaltyBooked = signal<number | null>(null);
  protected readonly loyaltyVisits = signal(0);
  private lastLoyaltyPhone = '';
  protected readonly services = signal<PublicService[]>([]);
  /** "Por elegir": para quien aún no sabe qué servicio o diseño quiere (salones de belleza y de uñas). */
  protected readonly holdService = signal<PublicService | null>(null);
  protected readonly categoryFilter = signal('');
  protected readonly staff = signal<PublicStaff[]>([]);
  protected readonly selectedService = signal<PublicService | null>(null);
  /** Opción elegida del servicio (si tiene); cambia precio y duración. */
  protected readonly selectedVariant = signal<string | null>(null);
  protected readonly selectedStaff = signal<PublicStaff | null>(null);
  /** "Cualquiera disponible": el horario elegido define quién atiende. */
  protected readonly anyStaff = signal(false);
  protected readonly extraIds = signal<number[]>([]);
  protected readonly showOptional = signal(false);
  protected readonly remembered = signal(false);
  /** Primer horario libre de los próximos días con lugar, para reservar "lo antes posible" sin calendario. */
  protected readonly soonest = signal<AvailabilitySlot[]>([]);
  /** Mientras se buscan los atajos de "Lo más pronto" se reserva su lugar, para que el calendario no salte al cargarlos. */
  protected readonly soonestLoading = signal(false);
  /** Aviso cuando el horario se ocupó mientras el cliente llenaba sus datos. */
  protected readonly bumpNotice = signal<string | null>(null);
  /** Si les ganaron un horario: los libres más cercanos de ese mismo día. */
  protected readonly nearby = signal<AvailabilitySlot[]>([]);
  protected readonly manageCopied = signal(false);
  /** Fotos de referencia para cotizar, ya comprimidas (data URL). */
  protected readonly refPhotos = signal<string[]>([]);
  protected readonly photoError = signal<string | null>(null);
  /** Campo oculto: si llega con texto, lo llenó un bot. */
  protected readonly trap = signal('');
  /** El celular puede compartir imágenes directo a WhatsApp (Android y iPhone recientes). */
  protected readonly canShareFiles = canShareImages();
  private lastPackagePhone = '';
  private dayHops = 0;
  private pendingSoonest = false;
  protected readonly resource = signal<string | null>(null);
  protected readonly answers = signal('');
  protected readonly usePackage = signal(false);
  protected readonly packageLeft = signal<{ label: string; total: number; remaining: number; expires_at?: string | null } | null>(null);
  /** El negocio vende paquetes en línea: sale el botón "Paquetes". */
  protected readonly hasPackages = signal(false);
  protected readonly date = signal(this.minDate);
  protected readonly waitName = signal('');
  protected readonly waitPhone = signal('');
  protected readonly waitSent = signal(false);
  protected readonly waitBusy = signal(false);
  protected readonly waitError = signal<string | null>(null);
  protected readonly openDays = signal<string[]>([]);
  protected readonly slots = signal<AvailabilitySlot[]>([]);
  protected readonly selectedSlot = signal<string | null>(null);
  protected readonly slotGroups = computed(() => {
    const groups = [
      { label: 'Mañana', slots: [] as AvailabilitySlot[] },
      { label: 'Tarde', slots: [] as AvailabilitySlot[] },
      { label: 'Noche', slots: [] as AvailabilitySlot[] },
    ];
    for (const slot of this.slots()) {
      const hour = slotHour(slot.starts_at);
      groups[hour < 12 ? 0 : hour < 18 ? 1 : 2].slots.push(slot);
    }
    return groups.filter((group) => group.slots.length > 0);
  });
  protected readonly confirmation = signal<Appointment | null>(null);

  protected readonly isLoading = signal(true);
  protected readonly logoFailed = signal(false);
  protected readonly slotsLoading = signal(false);
  protected readonly isSaving = signal(false);
  protected readonly loadError = signal<LoadFailure | null>(null);
  protected readonly slotsError = signal<string | null>(null);
  protected readonly formError = signal<string | null>(null);
  private readonly validationTick = signal(0);
  /** Se pone en true al tocar "Confirmar" con datos faltantes: hasta entonces el aviso "Falta:" va en gris, sin asustar. */
  protected readonly triedConfirm = signal(false);

  protected readonly clientForm = new FormGroup({
    client_name: new FormControl('', {
      nonNullable: true,
      validators: [Validators.required, notBlank, Validators.maxLength(255)],
    }),
    client_phone: new FormControl('', {
      nonNullable: true,
      validators: [Validators.required, Validators.maxLength(32), phoneDigits],
    }),
    client_email: new FormControl('', {
      nonNullable: true,
      validators: [Validators.email, Validators.maxLength(255)],
    }),
    notes: new FormControl('', { nonNullable: true, validators: [Validators.maxLength(2000)] }),
  });

  private readonly formEvents = toSignal(this.clientForm.events, { initialValue: undefined });

  protected readonly shopNote = computed(() => noteOf(this.brand()));
  protected readonly gallery = computed(() => this.shopNote().photos);
  /** Aviso arriba solo si el próximo cierre empieza en los siguientes 30 días. */
  protected readonly closedLabel = computed(() => {
    const next = nextClosure(this.shopNote(), todayInputValue());
    const soon = new Date();
    soon.setDate(soon.getDate() + 30);
    return next && next.from <= soon.toISOString().slice(0, 10) ? closureSpan(next) + (next.label ? ` (${next.label})` : '') : '';
  });
  protected readonly payMethods = computed(() => methodsSentence(this.brand()?.payment_methods));
  protected readonly offer = computed(() => liveOffer(this.shopNote(), todayInputValue()));
  protected readonly primaryColor = computed(() => safeColor(this.brand()?.primary_color));
  /** Tema elegido en Configuración → Apariencia. */
  protected readonly onPrimary = computed(() => textOn(this.primaryColor()));
  /** El color de marca como texto sobre fondo claro: se oscurece lo justo para pasar 4.5:1. */
  protected readonly inkColor = computed(() => readableOn(this.primaryColor()));
  protected readonly accentColor = computed(() => {
    const value = this.brand()?.accent_color;
    return value && /^#[0-9a-f]{6}$/i.test(value) ? value : this.primaryColor();
  });
  protected readonly buttonRadius = computed(() => SHAPE_RADIUS[(this.brand()?.button_shape as ButtonShape) || 'pill'] ?? '999px');
  protected readonly fontFamily = computed(() => FONT_STACKS[(this.brand()?.font_style as FontStyle) || 'modern'] ?? null);
  protected readonly headerStyle = computed(() => this.brand()?.header_style || 'cover');
  protected readonly canvasColor = computed(() => {
    const value = this.brand()?.canvas_color;
    return value && /^#[0-9a-f]{6}$/i.test(value) ? value : null;
  });
  /** Quien atiende, con los favoritos primero. */
  protected readonly staffList = computed(() => favoritesFirst(this.eligibleStaff(), this.favorites().staff));
  protected readonly eligibleStaff = computed(() => {
    const service = this.selectedService();
    const members = this.staff();
    if (!service) {
      return members;
    }
    return members.filter((member) => {
      const ids = member.service_ids ?? [];
      return ids.includes(service.id) && this.extraIds().every((id) => ids.includes(id));
    });
  });
  protected readonly canChooseSchedule = computed(
    () =>
      this.selectedService() !== null &&
      (!(this.selectedService()?.variants ?? []).length || this.selectedVariant() !== null) &&
      (this.selectedStaff() !== null || this.anyStaff()),
  );
  protected readonly chosenServices = computed(() => {
    const picked = this.selectedService();
    if (!picked) {
      return [];
    }
    const option = (picked.variants ?? []).find((item) => item.name === this.selectedVariant());
    const main = option ? { ...picked, name: `${picked.name} · ${option.name}`, price: option.price, duration_minutes: option.duration_minutes } : picked;
    const extras = this.services().filter((service) => this.extraIds().includes(service.id));
    return [main, ...extras];
  });
  protected readonly totalMinutes = computed(() =>
    this.chosenServices().reduce((total, service) => total + service.duration_minutes, 0),
  );
  /** Cuánto paga hoy y cuánto en la cita, para que no haya sorpresas antes de confirmar. */
  protected readonly money = computed(() => {
    const chosen = this.chosenServices();
    if (!chosen.length) {
      return null;
    }
    const variable = chosen.some((service) => service.variable_price);
    const total = chosen.reduce((sum, service) => sum + (service.variable_price ? 0 : service.price), 0);
    const deposit = this.depositAmount() ?? 0;
    const discount = this.discount();
    const off = discount && !variable ? Math.round(total * discount.percent) / 100 : 0;
    const final = total - off;
    return { variable, total, deposit, later: Math.max(final - deposit, 0), discount, off, final };
  });
  /** Mayor descuento que aplicaría (cupón o clienta frecuente); no se suman. */
  protected readonly discount = computed(() => {
    if (this.usePackage()) {
      return null;
    }
    const couponOff = this.couponChecked() && this.couponChecked() === this.coupon().trim().toUpperCase() ? this.couponPercent() ?? 0 : 0;
    const loyaltyOff = this.loyaltyPercent() ?? 0;
    if (!couponOff && !loyaltyOff) {
      return null;
    }
    return couponOff >= loyaltyOff
      ? { percent: couponOff, label: `Cupón ${this.couponChecked()}` }
      : { percent: loyaltyOff, label: `${this.copy().client} frecuente` };
  });
  protected readonly policy = computed(() => {
    const text = this.brand()?.cancel_policy?.trim();
    if (text) {
      return text;
    }
    const hours = this.brand()?.cancel_hours;
    return hours ? `Puedes cambiar o cancelar tu cita hasta ${hours} h antes desde el enlace que te damos al reservar.` : null;
  });
  protected readonly summary = computed(() => {
    const chosen = this.chosenServices();
    if (!chosen.length) {
      return null;
    }
    const minutes = this.totalMinutes();
    const variable = chosen.some((service) => service.variable_price);
    const atVisitOnly = chosen.filter((service) => service.variable_price).every((service) => service.price_at_visit);
    const price = chosen.reduce((total, service) => total + (service.variable_price ? 0 : service.price), 0);
    const slot = this.selectedSlot();
    const who = this.selectedStaff()?.full_name ?? (this.anyStaff() ? 'quien esté disponible' : null);
    return {
      title: chosen.length > 1 ? `${chosen[0].name} + ${chosen.length - 1} más` : chosen[0].name,
      detail: `${this.formatMinutes(minutes)} · ${variable ? (price ? `desde ${this.formatPrice(price)}` : atVisitOnly ? 'precio en la cita' : 'precio por cotizar') : this.formatPrice(price)}`,
      who,
      when: slot ? `${this.formatDate(slot)} · ${this.formatTime(slot)}` : null,
      whenShort: slot ? `${new Date(slot).toLocaleDateString('es-MX', { weekday: 'short', day: 'numeric' }).replace('.', '')} · ${this.formatTime(slot)}` : null,
      whenDay: slot ? this.formatDate(slot) : null,
      whenTime: slot ? this.formatTime(slot) : null,
    };
  });

  protected readonly nameError = computed(() => {
    this.formEvents();
    this.validationTick();
    return this.fieldError('client_name', {
      required: 'Ingresa tu nombre.',
      maxlength: 'El nombre es demasiado largo.',
    });
  });

  protected readonly phoneError = computed(() => {
    this.formEvents();
    this.validationTick();
    return this.fieldError('client_phone', {
      required: 'Ingresa tu teléfono.',
      phone: 'Escribe tu teléfono a 10 dígitos.',
      maxlength: 'El teléfono es demasiado largo.',
    });
  });

  /** Lo que falta para poder reservar: mientras haya algo, el botón queda apagado y se dice qué es. */
  protected readonly detailsMissing = computed<string[]>(() => {
    this.formEvents();
    const { client_name, client_phone, client_email } = this.clientForm.controls;
    const list: string[] = [];
    if (!client_name.value.trim()) {
      list.push('tu nombre');
    }
    if (client_phone.invalid || !client_phone.value.trim()) {
      list.push('tu teléfono a 10 dígitos');
    }
    if (client_email.value.trim() && client_email.invalid) {
      list.push('un correo válido');
    }
    return list;
  });

  protected readonly emailError = computed(() => {
    this.formEvents();
    this.validationTick();
    return this.fieldError('client_email', {
      email: 'Ingresa un correo válido.',
      maxlength: 'El correo es demasiado largo.',
    });
  });

  constructor() {
    this.restoreClient();
    this.loadCatalog();
    this.loadMine();
    this.track('visit');
    // Los horarios se revisan solos mientras la persona elige y llena sus datos (y al regresar a la pestaña).
    liveTick(45000)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe(() => this.refreshLive());
  }

  /** Vuelve a pedir los horarios en silencio. En Datos avisa de inmediato si ya le ganaron el horario elegido. */
  private refreshLive(): void {
    const service = this.selectedService();
    if (this.confirmation() || this.isSaving() || !service || !this.canChooseSchedule()) {
      return;
    }
    if (this.step() === 2) {
      this.loadOpenDays(false);
      this.loadSlots(true);
      return;
    }
    const slot = this.selectedSlot();
    if (this.step() !== 3 || !slot) {
      return;
    }
    this.bookingApi
      .getAvailability(this.slug, service.id, this.selectedStaff()?.id ?? null, slot.slice(0, 10), this.extraIds(), this.resource(), this.selectedVariant())
      .pipe(
        map((rows) => rows as AvailabilitySlot[] | null),
        catchError(() => of(null)),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe((rows) => {
        if (rows && this.step() === 3 && this.selectedSlot() === slot && !this.isSaving() && !rows.some((row) => row.starts_at === slot)) {
          this.bounceToSchedule(null);
        }
      });
  }

  /** Identificador al azar de esta visita (no es un dato personal): cuenta los pasos del embudo una vez por visita. */
  private visitorId(): string {
    try {
      const saved = sessionStorage.getItem('nexia-visitor');
      if (saved) {
        return saved;
      }
      const fresh = (crypto.randomUUID?.() ?? `${Date.now()}${Math.random()}`).replace(/[^A-Za-z0-9]/g, '').slice(0, 24).padEnd(8, '0');
      sessionStorage.setItem('nexia-visitor', fresh);
      return fresh;
    } catch {
      return `v${Math.random().toString(36).slice(2, 14).padEnd(8, '0')}`;
    }
  }

  private track(step: 'visit' | 'service' | 'slot' | 'confirmed'): void {
    this.bookingApi.trackStep(this.slug, this.visitorId(), step);
  }

  /** Sin centavos cuando el precio es redondo: "$280", no "$280.00". */
  protected formatPrice(price: number): string {
    return Number.isInteger(price) ? this.currencyWhole.format(price) : this.currency.format(price);
  }

  /** "45 min", "1 h" o "3 h 31 min": más fácil de leer que 211 min. */
  protected formatMinutes(total: number): string {
    return formatMinutes(total);
  }

  /** Duración real de la cita ya reservada (con extras), o null si la API no manda el final. */
  protected durationOf(appointment: Appointment): string | null {
    const minutes = minutesBetween(appointment.starts_at, appointment.ends_at);
    return minutes ? formatMinutes(minutes) : null;
  }

  /** Total de la cita: el que quedó guardado (opción y extras) o el del servicio si no es de precio variable. */
  protected totalOf(appointment: Appointment): number | null {
    if (appointment.quoted_price != null) {
      return appointment.quoted_price;
    }
    const service = this.selectedService();
    return service && !service.variable_price ? service.price : null;
  }

  /** Servicio por cotizar y todavía sin precio: la pantalla de confirmación cambia a "falta el precio". */
  protected needsQuote(appointment: Appointment): boolean {
    const service = this.selectedService();
    return Boolean(service?.variable_price) && !service?.price_at_visit && appointment.quoted_price == null;
  }

  protected formatTime(value: string): string {
    return formatSlotTime(value, this.timeFormat);
  }

  protected formatDate(value: string): string {
    const parsed = new Date(value);
    if (Number.isNaN(parsed.getTime())) {
      return value;
    }
    return this.dateFormat.format(parsed);
  }

  protected minVariant(service: PublicService): number {
    return Math.min(...(service.variants ?? []).map((item) => item.price));
  }

  private static readFavorites(): string | null {
    try {
      return localStorage.getItem(FAVORITES_KEY);
    } catch {
      return null;
    }
  }

  protected isFavorite(kind: 'services' | 'staff', id: number): boolean {
    return this.favorites()[kind].includes(id);
  }

  /** Corazón de un servicio o de una persona: queda guardado en el navegador. */
  protected toggleFavorite(kind: 'services' | 'staff', id: number): void {
    try {
      localStorage.setItem(FAVORITES_KEY, toggleFavorite(localStorage.getItem(FAVORITES_KEY), this.slug, kind, id));
    } catch {
      // Sin almacenamiento el corazón funciona esta visita, pero no se recuerda.
    }
    this.favorites.update((current) => ({ ...current, [kind]: current[kind].includes(id) ? current[kind].filter((item) => item !== id) : [...current[kind], id] }));
  }

  protected selectService(service: PublicService): void {
    if (this.selectedService()?.id !== service.id) {
      this.selectedVariant.set(null);
    }
    this.selectedService.set(service);
    this.lookPackage(this.clientForm.controls.client_phone.value);
    this.track('service');
    this.selectedSlot.set(null);
    this.extraIds.update((ids) => ids.filter((id) => id !== service.id));
    this.settleStaff();
    this.scrollToNext();
    // Sin extras que ofrecer, opciones ni colaboradora que elegir, no hay nada más que decidir aquí.
    if (this.services().length === 1 && !(service.variants ?? []).length && this.canChooseSchedule()) {
      this.goToSchedule();
    }
  }

  /** Baja hasta "¿Sumas otro servicio?" y la persona que atiende, si quedan fuera de la pantalla (celular y escritorio). */
  private scrollToNext(): void {
    if (typeof window === 'undefined') {
      return;
    }
    setTimeout(() => {
      const anchor = document.getElementById('tras-servicio');
      if (anchor) {
        const top = anchor.getBoundingClientRect().top;
        if (top > window.innerHeight * 0.55 && top < window.innerHeight * 1.1) {
          // Solo si está cerca: deja a quien atiende a media pantalla. Si queda lejos, no se baja: la barra inferior ya muestra la elección.
          window.scrollBy({ top: top - window.innerHeight * 0.4, behavior: scrollBehavior() });
        }
      }
    }, 120);
  }

  /** Quita a la colaboradora si ya no hace todo lo elegido y la elige sola cuando solo hay una. */
  private settleStaff(): void {
    const eligible = this.eligibleStaff();
    const current = this.selectedStaff();
    if (current && !eligible.some((member) => member.id === current.id)) {
      this.selectedStaff.set(null);
    }
    if (eligible.length === 1) {
      this.selectedStaff.set(eligible[0]);
    }
    if (eligible.length < 2) {
      this.anyStaff.set(false);
    }
  }

  protected initials(name: string): string {
    return (
      name
        .split(' ')
        .filter(Boolean)
        .slice(0, 2)
        .map((part) => part[0]?.toUpperCase() ?? '')
        .join('') || 'EQ'
    );
  }

  protected selectStaff(member: PublicStaff): void {
    this.selectedStaff.set(member);
    this.anyStaff.set(false);
    this.selectedSlot.set(null);
    this.goToSchedule();
  }

  protected chooseAnyStaff(): void {
    this.selectedStaff.set(null);
    this.anyStaff.set(true);
    this.selectedSlot.set(null);
    this.goToSchedule();
  }

  protected goToSchedule(): void {
    if (!this.canChooseSchedule()) {
      // El botón de abajo dice "Elige quién te atiende": al tocarlo lleva a esa parte en vez de no hacer nada.
      this.scrollToNext();
      return;
    }
    this.moveTo(2);
    this.dayHops = 0;
    this.bumpNotice.set(null);
    this.soonest.set([]);
    this.pendingSoonest = true;
    this.soonestLoading.set(true);
    if (this.date() < this.minDate) {
      this.date.set(this.minDate);
    }
    this.loadOpenDays(true);
  }

  private loadSoonest(days: string[]): void {
    const service = this.selectedService();
    const picks = days.slice(0, 3);
    if (!service || !picks.length) {
      this.soonest.set([]);
      this.soonestLoading.set(false);
      return;
    }
    const staffId = this.selectedStaff()?.id ?? null;
    forkJoin(
      picks.map((day) =>
        this.bookingApi.getAvailability(this.slug, service.id, staffId, day, this.extraIds(), this.resource(), this.selectedVariant()).pipe(
          map((rows) => rows[0] ?? null),
          catchError(() => of(null)),
        ),
      ),
    )
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe((rows) => {
        this.soonest.set(rows.filter((row): row is AvailabilitySlot => row !== null));
        this.soonestLoading.set(false);
      });
  }

  protected pickSoonest(slot: AvailabilitySlot): void {
    this.date.set(slot.starts_at.slice(0, 10));
    this.selectSlot(slot);
  }

  /** "Hoy", "Mañana" o "jue 16", para que los atajos se lean de un vistazo. */
  protected dayLabel(value: string): string {
    const iso = value.slice(0, 10);
    if (iso === this.minDate) {
      return 'Hoy';
    }
    const tomorrow = new Date(`${this.minDate}T12:00:00`);
    tomorrow.setDate(tomorrow.getDate() + 1);
    if (iso === this.dayIso(tomorrow)) {
      return 'Mañana';
    }
    return new Intl.DateTimeFormat('es-MX', { weekday: 'short', day: 'numeric' }).format(new Date(`${iso}T12:00:00`));
  }

  /** Nombre del día para lectores de pantalla: dice si tiene horarios libres. */
  protected dayAria(day: Date): string {
    const text = day.toLocaleDateString('es-MX', { weekday: 'long', day: 'numeric', month: 'long' });
    return `${text}, ${this.openDays().includes(this.dayIso(day)) ? 'con horarios libres' : 'sin horarios'}`;
  }

  /** El siguiente día con horarios (dentro del mes a la vista), para no buscarlo a mano cuando el día elegido está cerrado o lleno. */
  protected readonly nextOpenDay = computed(() => [...this.openDays()].filter((day) => day > this.date()).sort()[0] ?? null);

  protected nextOpenLabel(): string {
    const day = this.nextOpenDay();
    return day ? new Date(`${day}T12:00:00`).toLocaleDateString('es-MX', { weekday: 'short', day: 'numeric', month: 'short' }).replace('.', '') : '';
  }

  protected goToNextOpenDay(): void {
    const day = this.nextOpenDay();
    if (day) {
      this.onDate(day);
    }
  }

  protected onDate(value: string): void {
    this.date.set(value);
    this.selectedSlot.set(null);
    this.waitSent.set(false);
    this.loadSlots();
  }

  protected monthDays(): Date[] {
    const cursor = new Date(`${this.date()}T12:00:00`);
    const start = new Date(cursor.getFullYear(), cursor.getMonth(), 1);
    const lead = (start.getDay() + 6) % 7;
    const count = new Date(start.getFullYear(), start.getMonth() + 1, 0).getDate();
    const days: Date[] = [];
    for (let index = 0; index < lead; index += 1) {
      days.push(new Date(start.getFullYear(), start.getMonth(), 1 - lead + index));
    }
    for (let day = 1; day <= count; day += 1) {
      days.push(new Date(start.getFullYear(), start.getMonth(), day));
    }
    return days;
  }

  protected monthLabel(): string {
    return new Intl.DateTimeFormat('es-MX', { month: 'long', year: 'numeric' }).format(new Date(`${this.date()}T12:00:00`));
  }

  protected themeLabel(): string {
    const month = new Date(`${this.date()}T12:00:00`).getMonth();
    if (month === 9) return 'Halloween';
    if (month === 10) return 'Día de Muertos';
    if (month === 11) return 'Navidad y Año Nuevo';
    if (month === 1) return 'San Valentín';
    return '';
  }

  protected dateMonth(): number {
    return new Date(`${this.date()}T12:00:00`).getMonth();
  }

  protected dayIso(day: Date): string {
    const month = String(day.getMonth() + 1).padStart(2, '0');
    const date = String(day.getDate()).padStart(2, '0');
    return `${day.getFullYear()}-${month}-${date}`;
  }

  protected toggleExtra(id: number): void {
    this.extraIds.update((ids) => (ids.includes(id) ? ids.filter((item) => item !== id) : [...ids, id]));
    this.selectedSlot.set(null);
    this.settleStaff();
  }

  /** "2026-12-31" → "31 dic". */
  protected shortDate(iso: string): string {
    const date = new Date(`${iso}T12:00:00`);
    return Number.isNaN(date.getTime()) ? iso : new Intl.DateTimeFormat('es-MX', { day: 'numeric', month: 'short' }).format(date).replace('.', '');
  }

  /** Deja en el teléfono solo lo que puede llevar: números, espacios, guiones, paréntesis y el + de la lada. */
  protected cleanPhone(input: HTMLInputElement): string {
    const clean = input.value.replace(/[^\d\s+()-]/g, '');
    if (clean !== input.value) {
      input.value = clean;
      this.clientForm.controls.client_phone.setValue(clean);
    }
    return clean;
  }

  protected lookPackage(phone: string): void {
    this.lookLoyalty(phone);
    const trimmed = phone.trim();
    if (trimmed.replace(/\D/g, '').length < 10) {
      this.lastPackagePhone = '';
      this.packageLeft.set(null);
      this.usePackage.set(false);
      return;
    }
    // Un paquete sirve para un servicio: si cambia el servicio, se vuelve a preguntar.
    const key = `${trimmed}|${this.selectedService()?.id ?? ''}`;
    if (key === this.lastPackagePhone) {
      return;
    }
    this.lastPackagePhone = key;
    this.bookingApi.packageLeft(this.slug, trimmed, this.selectedService()?.id).pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
      next: (row) => {
        this.packageLeft.set(row);
        if (!row) {
          this.usePackage.set(false);
        }
      },
      error: () => this.packageLeft.set(null),
    });
  }

  /** Aviso de descuento por clienta frecuente en cuanto el teléfono está completo. */
  private lookLoyalty(phone: string): void {
    const trimmed = phone.trim();
    if (trimmed.replace(/\D/g, '').length < 10) {
      this.lastLoyaltyPhone = '';
      this.loyaltyReward.set(null);
      this.loyaltyBooked.set(null);
      return;
    }
    if (trimmed === this.lastLoyaltyPhone) {
      return;
    }
    this.lastLoyaltyPhone = trimmed;
    const coupon = this.couponChecked();
    if (!this.loyaltyPlan()) {
      this.loyaltyReward.set(null);
      this.loyaltyBooked.set(null);
      if (coupon) {
        this.checkCoupon();
      }
      return;
    }
    this.bookingApi
      .getLoyalty(this.slug, trimmed, coupon || null)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (row) => {
          this.loyaltyReward.set(row.reward ?? null);
          this.loyaltyBooked.set(row.booked ?? row.visits);
          this.loyaltyVisits.set(row.visits);
          if (coupon) {
            this.couponPercent.set(row.coupon_percent ?? null);
            this.couponError.set(row.coupon_percent ? null : 'Ese cupón no es válido');
          }
        },
        error: () => {
          this.loyaltyReward.set(null);
          this.loyaltyBooked.set(null);
        },
      });
  }

  protected onCoupon(value: string): void {
    this.coupon.set(value);
    this.couponError.set(null);
    if (value.trim().toUpperCase() !== this.couponChecked()) {
      this.couponChecked.set('');
      this.couponPercent.set(null);
    }
  }

  /** Revisa el cupón solo para mostrar el descuento; el backend lo vuelve a validar al reservar. */
  protected checkCoupon(): void {
    const code = this.coupon().trim().toUpperCase();
    if (!code) {
      this.couponChecked.set('');
      this.couponPercent.set(null);
      this.couponError.set(null);
      return;
    }
    const phone = this.clientForm.controls.client_phone.value.trim();
    this.bookingApi
      .getLoyalty(this.slug, phone, code)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (row) => {
          this.couponChecked.set(code);
          this.couponPercent.set(row.coupon_percent ?? null);
          this.couponError.set(row.coupon_percent ? null : 'Ese cupón no es válido');
        },
        error: () => this.couponError.set('No pudimos revisar el cupón. Igual se aplica al confirmar si es válido.'),
      });
  }

  protected stars(filled: number): boolean[] {
    return [1, 2, 3, 4, 5].map((value) => value <= filled);
  }

  protected manageHref(token: string): string {
    return `/${this.slug}/manage/${token}`;
  }

  protected pickResource(value: string | number | null): void {
    this.resource.set(typeof value === 'string' && value ? value : null);
    this.selectedSlot.set(null);
    this.loadSlots();
    this.loadOpenDays(false);
  }

  protected resourcePicks(): { value: string; label: string }[] {
    return [{ value: '', label: 'Sin recurso' }, ...this.resourceList().map((item) => ({ value: item, label: item }))];
  }

  protected resourceList(): string[] {
    return (this.brand()?.resources ?? '').split(',').map((item) => item.trim()).filter(Boolean);
  }

  protected maxDate(): string {
    const ahead = this.brand()?.max_days_ahead ?? 90;
    const day = new Date();
    day.setDate(day.getDate() + ahead);
    const month = String(day.getMonth() + 1).padStart(2, '0');
    const date = String(day.getDate()).padStart(2, '0');
    return `${day.getFullYear()}-${month}-${date}`;
  }

  protected pickMonthDay(day: Date): void {
    const iso = this.dayIso(day);
    if (iso < this.minDate || iso > this.maxDate() || day.getMonth() !== new Date(`${this.date()}T12:00:00`).getMonth()) {
      return;
    }
    this.onDate(iso);
    // En celular las horas quedan debajo del calendario: si no se ven, se lleva la vista hasta ellas.
    setTimeout(() => {
      const anchor = document.getElementById('horas-dia');
      if (anchor && anchor.getBoundingClientRect().top > window.innerHeight * 0.5) {
        anchor.scrollIntoView({ behavior: scrollBehavior(), block: 'start' });
      }
    }, 60);
  }

  protected shiftMonth(direction: -1 | 1): void {
    const cursor = new Date(`${this.date()}T12:00:00`);
    const next = new Date(cursor.getFullYear(), cursor.getMonth() + direction, 1);
    const iso = this.dayIso(next);
    if (iso > this.maxDate()) {
      return;
    }
    this.date.set(iso < this.minDate ? this.minDate : iso);
    this.selectedSlot.set(null);
    this.waitSent.set(false);
    // Al cambiar de mes a mano se queda en ese mes, aunque esté lleno.
    this.dayHops = 2;
    this.loadOpenDays(true);
  }

  private daysRequest = 0;

  /**
   * Marca los días con horarios del mes visible. Con `landOnOpenDay`, si el día elegido está lleno
   * salta al primero libre (y prueba el mes siguiente si este ya no tiene), luego carga sus horarios.
   */
  private loadOpenDays(landOnOpenDay: boolean): void {
    const service = this.selectedService();
    if (!service || !this.canChooseSchedule()) {
      return;
    }
    const requestId = ++this.daysRequest;
    if (landOnOpenDay) {
      this.slotsLoading.set(true);
      this.slotsError.set(null);
    }
    this.bookingApi
      .getAvailableDays(this.slug, service.id, this.selectedStaff()?.id ?? null, this.date().slice(0, 7), this.extraIds(), this.resource(), this.selectedVariant())
      .pipe(
        catchError(() => of([] as string[])),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe((days) => {
        if (requestId !== this.daysRequest) {
          return;
        }
        this.openDays.set(days);
        if (this.pendingSoonest && (days.length || this.dayHops >= 2)) {
          this.pendingSoonest = false;
          this.loadSoonest(days);
        }
        if (!landOnOpenDay) {
          return;
        }
        if (!days.includes(this.date())) {
          if (days.length) {
            this.date.set(days[0]);
          } else if (this.dayHops < 2) {
            const cursor = new Date(`${this.date()}T12:00:00`);
            const next = this.dayIso(new Date(cursor.getFullYear(), cursor.getMonth() + 1, 1));
            if (next <= this.maxDate()) {
              this.dayHops += 1;
              this.date.set(next);
              this.loadOpenDays(true);
              return;
            }
          }
        }
        if (this.pendingSoonest) {
          this.pendingSoonest = false;
          this.loadSoonest([]);
        }
        this.loadSlots();
      });
  }

  protected joinWait(): void {
    const service = this.selectedService();
    const memberId = this.selectedStaff()?.id ?? this.eligibleStaff()[0]?.id;
    const name = this.waitName().trim();
    const phone = this.waitPhone().replace(/\D/g, '');
    if (!service || !memberId || this.waitSent() || this.waitBusy()) {
      return;
    }
    if (name.length < 2) {
      this.waitError.set('Escribe tu nombre.');
      return;
    }
    if (phone.length !== 10) {
      this.waitError.set('Escribe tu teléfono de 10 dígitos.');
      return;
    }
    this.waitError.set(null);
    this.waitBusy.set(true);
    this.bookingApi
      .joinWaitlist(this.slug, {
        service_id: service.id,
        staff_id: memberId,
        day: this.date(),
        client_name: name,
        client_phone: phone,
      })
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: () => {
          this.waitBusy.set(false);
          this.waitSent.set(true);
        },
        error: (error: unknown) => {
          this.waitBusy.set(false);
          this.waitError.set(readError(error, 'No pudimos guardar tus datos. Intenta de nuevo.'));
        },
      });
  }

  private slotStaffId: number | null = null;

  protected selectSlot(slot: AvailabilitySlot): void {
    this.nearby.set([]);
    this.selectedSlot.set(slot.starts_at);
    this.track('slot');
    this.slotStaffId = slot.staff_id ?? null;
    this.bumpNotice.set(null);
    this.moveTo(3);
  }

  /** Le ganaron el horario (o ya no cumple la anticipación): de regreso a Horario con lo actualizado. */
  private bounceToSchedule(detail: string | null): void {
    const taken = this.selectedSlot();
    this.nearby.set([]);
    this.selectedSlot.set(null);
    this.slotStaffId = null;
    this.bumpNotice.set(
      detail && detail !== 'Ese horario ya no está disponible'
        ? `${detail}. Elige otro horario; tus datos se quedan guardados.`
        : 'Alguien tomó ese horario mientras llenabas tus datos. Elige otro; tus datos se quedan guardados.',
    );
    this.step.set(2);
    scrollToTop();
    this.pendingSoonest = true;
    this.soonestLoading.set(true);
    this.dayHops = 0;
    this.loadOpenDays(true);
    if (taken) {
      this.loadNearby(taken);
    }
  }

  /** Busca, en el mismo día, los horarios más cercanos al que se llevaron. */
  private loadNearby(taken: string): void {
    const service = this.selectedService();
    if (!service) {
      return;
    }
    this.bookingApi
      .getAvailability(this.slug, service.id, this.selectedStaff()?.id ?? null, taken.slice(0, 10), this.extraIds(), this.resource(), this.selectedVariant())
      .pipe(catchError(() => of([] as AvailabilitySlot[])), takeUntilDestroyed(this.destroyRef))
      .subscribe((rows) => this.nearby.set(nearestSlots(rows, taken)));
  }

  protected goToDetails(): void {
    if (!this.selectedSlot()) {
      return;
    }
    this.moveTo(3);
  }

  protected openStep(id: number): void {
    if (this.confirmation() || id < 1 || id > this.reached() || id === this.step()) {
      return;
    }
    this.step.set(id);
    scrollToTop();
    if (id === 2) {
      this.loadSlots();
      this.loadOpenDays(false);
    }
  }

  protected back(): void {
    // Si este paso tiene su entrada en el historial, se usa para que "Atrás" del navegador y el botón de la página coincidan.
    if (history.state?.nxStep === this.step() && !this.confirmation()) {
      history.back();
      return;
    }
    this.openStep(this.step() - 1);
  }

  protected depositAmount(): number | null {
    const account = this.brand()?.deposit_account;
    if (!account) {
      return null;
    }
    // "En la cita" no tiene precio que cotizar: el anticipo es el monto fijo, nunca un porcentaje.
    if (this.selectedService()?.variable_price && !this.selectedService()?.price_at_visit && this.brand()?.deposit_percent) {
      return null;
    }
    const own = this.selectedService()?.deposit_amount;
    const amount = own === undefined || own === null ? this.brand()?.deposit_amount : own;
    return amount ? amount : null;
  }

  protected holdsDeposit(): boolean {
    return this.depositAmount() != null || Boolean(this.selectedService()?.variable_price && !this.selectedService()?.price_at_visit && this.brand()?.deposit_percent && this.brand()?.deposit_account);
  }

  protected confirm(): void {
    const service = this.selectedService();
    const staffId = this.selectedStaff()?.id ?? this.slotStaffId;
    const startsAt = this.selectedSlot();
    if (!service || !staffId || !startsAt || this.isSaving()) {
      return;
    }

    this.validationTick.update((tick) => tick + 1);
    this.clientForm.markAllAsTouched();
    if (this.clientForm.invalid) {
      this.triedConfirm.set(true);
      // El botón no se apaga: al tocarlo se marcan en rojo los campos que faltan y se lleva la vista al primero.
      setTimeout(() => document.querySelector<HTMLElement>('#booking-form [aria-invalid="true"]')?.focus());
      return;
    }

    const { client_name, client_phone, client_email, notes } = this.clientForm.getRawValue();
    if (service.variable_price && !service.price_at_visit && !notes.trim()) {
      this.formError.set('Cuéntanos qué necesitas para cotizar.');
      return;
    }
    if (this.copy().pet && !this.petName().trim()) {
      this.formError.set('Escribe el nombre de la mascota.');
      return;
    }
    this.isSaving.set(true);
    this.formError.set(null);

    this.bookingApi
      .createAppointment(this.slug, {
        service_id: service.id,
        variant: this.selectedVariant(),
        staff_id: staffId,
        starts_at: startsAt,
        client_name,
        client_phone,
        client_email: client_email.trim() || null,
        notes: [this.copy().pet && this.petName().trim() ? `Mascota: ${this.petName().trim()}` : '', notes.trim()].filter(Boolean).join('\n') || null,
        extra_service_ids: this.extraIds(),
        resource_name: this.resource(),
        answers: this.answers().trim() || null,
        use_package: this.usePackage(),
        reference_photos: this.refPhotos(),
        website: this.trap() || null,
        coupon: this.coupon().trim() || null,
      })
      .pipe(
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe({
        next: (appointment) => {
          this.isSaving.set(false);
          this.confirmation.set(appointment);
          this.track('confirmed');
          this.moveTo(4);
          this.saveClient(client_name, client_phone, client_email);
          this.rememberVisit(appointment);
        },
        error: (error: unknown) => {
          this.isSaving.set(false);
          const detail = error instanceof HttpErrorResponse ? error.error?.detail : null;
          if (error instanceof HttpErrorResponse && error.status === 409 && !/paquete/i.test(String(detail ?? ''))) {
            this.bounceToSchedule(typeof detail === 'string' ? detail : null);
            return;
          }
          this.formError.set(readError(error, 'No pudimos registrar la cita.'));
        },
      });
  }

  protected restart(): void {
    this.step.set(1);
    this.reached.set(1);
    this.selectedService.set(null);
    this.selectedStaff.set(null);
    this.anyStaff.set(false);
    this.extraIds.set([]);
    this.categoryFilter.set('');
    this.selectedSlot.set(null);
    this.slotStaffId = null;
    this.slots.set([]);
    this.openDays.set([]);
    this.soonest.set([]);
    this.nearby.set([]);
    this.bumpNotice.set(null);
    this.manageCopied.set(false);
    this.refPhotos.set([]);
    this.photoError.set(null);
    this.answers.set('');
    this.coupon.set('');
    this.couponOpen.set(false);
    this.couponChecked.set('');
    this.couponPercent.set(null);
    this.couponError.set(null);
    this.lastLoyaltyPhone = '';
    this.loyaltyReward.set(null);
    this.loyaltyBooked.set(null);
    this.confirmation.set(null);
    this.proofSent.set(false);
    this.formError.set(null);
    this.clientForm.reset();
    this.showOptional.set(false);
    this.date.set(this.minDate);
    this.restoreClient();
    this.loadMine();
    scrollToTop();
  }

  private readMine(): SavedVisit[] {
    try {
      const rows = JSON.parse(localStorage.getItem(MINE_KEY) ?? '[]') as unknown;
      return Array.isArray(rows)
        ? rows.filter(
            (row): row is SavedVisit =>
              typeof row?.token === 'string' && typeof row?.slug === 'string' && typeof row?.starts_at === 'string',
          )
        : [];
    } catch {
      return [];
    }
  }

  private writeMine(rows: SavedVisit[]): void {
    try {
      localStorage.setItem(MINE_KEY, JSON.stringify(rows.slice(-20)));
    } catch {
      // Sin almacenamiento: el cliente conserva el enlace que le damos al reservar.
    }
  }

  private rememberVisit(appointment: Appointment): void {
    const token = appointment.cancel_token;
    if (!token || !this.slug) {
      return;
    }
    const rows = this.readMine().filter((row) => row.token !== token);
    this.writeMine([...rows, { token, slug: this.slug, starts_at: appointment.starts_at }]);
    try {
      const last: LastBooking = {
        service_id: appointment.service_id,
        staff_id: appointment.staff_id ?? null,
        service_name: appointment.service_name,
        staff_name: appointment.staff_name ?? null,
        token,
      };
      localStorage.setItem(LAST_BOOKING_KEY, withLastBooking(localStorage.getItem(LAST_BOOKING_KEY), this.slug, last));
      this.lastTick.update((n) => n + 1);
    } catch {
      // Recordarlo es una comodidad.
    }
  }

  /** "Reservar lo mismo": el servicio y la persona de la última vez, si siguen disponibles. */
  protected readonly again = computed(() => {
    this.lastTick();
    let raw: string | null = null;
    try {
      raw = localStorage.getItem(LAST_BOOKING_KEY);
    } catch {
      return null;
    }
    const last = lastBookingFor(raw, this.slug);
    const service = repeatable(last, this.services());
    if (!last || !service || this.shopNote().pause) {
      return null;
    }
    const member = this.staff().find((row) => row.id === last.staff_id) ?? null;
    return { service, member, label: member ? `${service.name} con ${member.full_name}` : service.name };
  });
  private readonly lastTick = signal(0);

  private forgetLastIfCancelled(cancelled: Set<string>): void {
    if (!cancelled.size) {
      return;
    }
    try {
      const last = lastBookingFor(localStorage.getItem(LAST_BOOKING_KEY), this.slug);
      if (last?.token && cancelled.has(last.token)) {
        localStorage.setItem(LAST_BOOKING_KEY, withoutLastBooking(localStorage.getItem(LAST_BOOKING_KEY), this.slug));
        this.lastTick.update((n) => n + 1);
      }
    } catch {
      // Sin almacenamiento: no hay nada que olvidar.
    }
  }

  protected repeatLast(): void {
    const again = this.again();
    if (!again) {
      return;
    }
    this.selectService(again.service);
    if (again.member && this.eligibleStaff().some((row) => row.id === again.member?.id)) {
      this.selectStaff(again.member);
    } else if (this.step() === 1) {
      this.chooseAnyStaff();
    }
  }

  /** Muestra las citas futuras guardadas en este dispositivo; descarta canceladas o pasadas. */
  private loadMine(): void {
    const now = Date.now();
    const all = this.readMine();
    const keep = all.filter((row) => new Date(row.starts_at).getTime() > now);
    if (keep.length !== all.length) {
      this.writeMine(keep);
    }
    const mine = keep.filter((row) => row.slug === this.slug);
    if (!mine.length) {
      this.upcoming.set([]);
      return;
    }
    forkJoin(
      mine.map((row) =>
        this.bookingApi.getManagedAppointment(row.token).pipe(
          map((detail) => ({ row, detail })),
          catchError((error: unknown) => of({ row, detail: null, gone: error instanceof HttpErrorResponse && error.status === 404 })),
        ),
      ),
    )
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe((results) => {
        const visible: UpcomingVisit[] = [];
        const drop = new Set<string>();
        const cancelled = new Set<string>();
        for (const result of results) {
          const detail = result.detail;
          if (!detail) {
            if ('gone' in result && result.gone) {
              drop.add(result.row.token);
              cancelled.add(result.row.token);
            }
            continue;
          }
          if (detail.is_cancelled || detail.is_past || detail.status === 'cancelled' || detail.status === 'no_show') {
            drop.add(result.row.token);
            if (detail.is_cancelled || detail.status === 'cancelled' || detail.status === 'no_show') {
              cancelled.add(result.row.token);
            }
            continue;
          }
          visible.push({
            ...result.row,
            starts_at: detail.starts_at,
            service_name: detail.service_name,
            staff_name: detail.staff_name,
            status: detail.status,
          });
        }
        if (drop.size) {
          this.writeMine(this.readMine().filter((row) => !drop.has(row.token)));
        }
        // Si la última cita se canceló, ya no se ofrece "Reservar lo mismo de la vez pasada".
        this.forgetLastIfCancelled(cancelled);
        this.upcoming.set(visible.sort((a, b) => a.starts_at.localeCompare(b.starts_at)));
      });
  }

  /** Quien ya reservó en este navegador encuentra su nombre y teléfono llenos. */
  private restoreClient(): void {
    try {
      const saved = JSON.parse(localStorage.getItem(CLIENT_KEY) ?? 'null') as
        | { name?: string; phone?: string; email?: string }
        | null;
      if (!saved?.name || !saved.phone) {
        return;
      }
      this.clientForm.patchValue({ client_name: saved.name, client_phone: saved.phone, client_email: saved.email ?? '' });
      this.waitName.set(saved.name);
      this.waitPhone.set(saved.phone);
      this.remembered.set(true);
      if (saved.email) {
        this.showOptional.set(true);
      }
      this.lastPackagePhone = '';
      this.lookPackage(saved.phone);
    } catch {
      // Sin almacenamiento disponible: el formulario simplemente queda vacío.
    }
  }

  private saveClient(name: string, phone: string, email: string): void {
    try {
      localStorage.setItem(CLIENT_KEY, JSON.stringify({ name: name.trim(), phone: phone.trim(), email: email.trim() }));
    } catch {
      // Recordar los datos es una comodidad; si falla no afecta la cita.
    }
  }

  protected forgetClient(): void {
    try {
      localStorage.removeItem(CLIENT_KEY);
      localStorage.setItem(LAST_BOOKING_KEY, withoutLastBooking(localStorage.getItem(LAST_BOOKING_KEY), this.slug));
      this.lastTick.update((n) => n + 1);
      localStorage.setItem(FAVORITES_KEY, clearFavorites(localStorage.getItem(FAVORITES_KEY), this.slug));
    } catch {
      // Nada que borrar.
    }
    this.favorites.set({ services: [], staff: [] });
    this.clientForm.patchValue({ client_name: '', client_phone: '', client_email: '' });
    this.clientForm.markAsUntouched();
    this.triedConfirm.set(false);
    this.waitName.set('');
    this.waitPhone.set('');
    this.remembered.set(false);
    this.lookPackage('');
  }

  /** "Reintentar" en la pantalla de error. */
  protected retryLoad(): void {
    this.loadError.set(null);
    this.isLoading.set(true);
    this.loadCatalog();
  }

  private loadCatalog(): void {
    if (!this.slug) {
      this.isLoading.set(false);
      this.loadError.set(missing());
      return;
    }

    forkJoin({
      brand: this.bookingApi.getPublicBusiness(this.slug),
      services: this.bookingApi.getPublicServices(this.slug),
      staff: this.bookingApi.getPublicStaff(this.slug),
    })
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: ({ brand, services, staff }) => {
          // Entró por un enlace anterior (QR viejo): se pasa al enlace actual.
          if (brand.slug && brand.slug !== this.slug) {
            location.replace(location.pathname.replace(`/${this.slug}/`, `/${brand.slug}/`) + location.search);
            return;
          }
          this.brand.set(brand);
          document.title = brand.name;
          this.services.set(services.filter((service) => !service.is_hold));
          this.holdService.set(services.find((service) => service.is_hold) ?? null);
          this.staff.set(staff);
          this.isLoading.set(false);
          // El teléfono recordado se revisó antes de conocer la lealtad del negocio.
          this.lastLoyaltyPhone = '';
          this.lookLoyalty(this.clientForm.controls.client_phone.value);
          this.bookingApi.packageOffers(this.slug).pipe(catchError(() => of([]))).subscribe((rows) => this.hasPackages.set(rows.length > 0));
          this.reviewsApi.getPublicReviews(this.slug).pipe(catchError(() => of([] as Review[]))).subscribe((rows) => this.opinions.set(rows));
        },
        error: (error: unknown) => {
          this.isLoading.set(false);
          this.loadError.set(loadFailure(error));
        },
      });
  }

  private loadSlots(quiet = false): void {
    const service = this.selectedService();
    const date = this.date();
    if (!service || !this.canChooseSchedule() || !date) {
      return;
    }

    const closure = closureOn(date, this.shopNote());
    if (closure) {
      this.slots.set([]);
      this.slotsLoading.set(false);
      this.slotsError.set(closure.from === closure.to ? `Ese día no abrimos${closure.label ? ` (${closure.label})` : ''}.` : `Cerramos del ${closureSpan(closure)}.`);
      return;
    }

    const requestId = ++this.slotsRequest;
    if (!quiet) {
      this.slotsLoading.set(true);
      this.slotsError.set(null);
    }

    this.bookingApi
      .getAvailability(this.slug, service.id, this.selectedStaff()?.id ?? null, date, this.extraIds(), this.resource(), this.selectedVariant())
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (slots) => {
          if (requestId !== this.slotsRequest) {
            return;
          }
          this.slots.set([...slots].sort((a, b) => a.starts_at.localeCompare(b.starts_at)));
          this.slotsLoading.set(false);
          this.slotsError.set(null);
        },
        error: (error: unknown) => {
          if (requestId !== this.slotsRequest || quiet) {
            // En una revisión en silencio, un error de red no borra los horarios que ya se ven.
            return;
          }
          this.slots.set([]);
          this.slotsLoading.set(false);
          this.slotsError.set(readError(error, 'No pudimos consultar los horarios.'));
        },
      });
  }

  protected readonly proofSent = signal(false);
  protected readonly accountCopied = signal(false);
  /** El bloque "Agregar otro servicio" empieza cerrado para no repetir todo el catálogo. */
  protected readonly extrasOpen = signal(false);
  protected readonly quotedLater = (service: PublicService): boolean => !(service.variants ?? []).length && !service.price_at_visit && !!service.variable_price;
  protected readonly atVisit = (service: PublicService): boolean => !(service.variants ?? []).length && !!service.price_at_visit;

  /** "Copiar CLABE" si la cuenta es una CLABE (18 dígitos); si no, "Copiar cuenta". */
  protected accountLabel(): string {
    return (this.brand()?.deposit_account ?? '').replace(/\D/g, '').length === 18 ? 'CLABE' : 'cuenta';
  }

  /** Cómo llegar en un toque: abre la ruta en Google Maps (la app del celular, si la tiene). */
  protected directionsHref(): string | null {
    const place = this.brand();
    return place && canNavigate(place) ? googleMapsUrl(place) : null;
  }

  protected copyAccount(): void {
    const account = this.brand()?.deposit_account ?? '';
    if (!account) {
      return;
    }
    void navigator.clipboard.writeText(account).then(() => this.accountCopied.set(true));
  }

  protected onProof(event: Event): void {
    const file = (event.target as HTMLInputElement).files?.[0];
    const appointment = this.confirmation();
    if (!file || !appointment?.cancel_token) {
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      const image = new Image();
      image.onload = () => {
        const size = 480;
        const scale = Math.min(1, size / Math.max(image.width, image.height));
        const canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.round(image.width * scale));
        canvas.height = Math.max(1, Math.round(image.height * scale));
        canvas.getContext('2d')?.drawImage(image, 0, 0, canvas.width, canvas.height);
        const data = canvas.toDataURL('image/jpeg', 0.72);
        if (data.length > 180000) {
          this.formError.set('Esa foto es demasiado pesada.');
          return;
        }
        this.bookingApi
          .uploadPaymentProof(appointment.cancel_token as string, data)
          .pipe(takeUntilDestroyed(this.destroyRef))
          .subscribe({
            next: () => this.proofSent.set(true),
            error: () => this.formError.set('No pudimos subir el comprobante.'),
          });
      };
      image.src = String(reader.result);
    };
    reader.readAsDataURL(file);
  }

  protected async onRefPhotos(event: Event): Promise<void> {
    const input = event.target as HTMLInputElement;
    const files = [...(input.files ?? [])].slice(0, 3 - this.refPhotos().length);
    input.value = '';
    this.photoError.set(null);
    for (const file of files) {
      const data = await shrinkImage(file);
      if (data) {
        this.refPhotos.update((photos) => [...photos, data].slice(0, 3));
      } else {
        this.photoError.set('No pudimos usar una de las fotos. Prueba con otra.');
      }
    }
  }

  protected removeRefPhoto(index: number): void {
    this.refPhotos.update((photos) => photos.filter((_, position) => position !== index));
  }

  /** Mensaje para el negocio con todo lo necesario para atender (o cotizar) sin preguntar de nuevo. */
  private whatsappText(appointment: Appointment, withPhotoLinks: boolean): string {
    const brand = this.brand();
    const atVisit = Boolean(this.selectedService()?.price_at_visit);
    const quote = Boolean(this.selectedService()?.variable_price) && !atVisit;
    const visit = this.copy().visit.toLowerCase();
    const service = [appointment.service_name || this.selectedService()?.name, appointment.extra_label].filter(Boolean).join(' + ');
    const lines = [
      quote
        ? `¡Hola${brand?.name ? `, ${brand.name}` : ''}! 👋 Quiero *cotizar* un servicio. Ya aparté mi lugar en su página de reservas:`
        : atVisit
          ? `¡Hola${brand?.name ? `, ${brand.name}` : ''}! 👋 Ya aparté mi lugar en su página de reservas. El diseño y el precio los acordamos en la ${visit}:`
          : `¡Hola${brand?.name ? `, ${brand.name}` : ''}! 👋 Acabo de reservar en su página. Estos son los datos de mi ${visit}:`,
      '',
      `📋 *Servicio:* ${service}`,
      `📅 *Día:* ${this.formatDate(appointment.starts_at)}`,
      `🕐 *Hora:* ${this.formatTime(appointment.starts_at)}`,
      `💁 *Con:* ${appointment.staff_name || this.selectedStaff()?.full_name || 'quien esté disponible'}`,
      `👤 *A nombre de:* ${appointment.client_name}${appointment.client_phone ? ` (${appointment.client_phone})` : ''}`,
    ];
    if (appointment.notes) {
      lines.push(`💬 *${quote ? 'Lo que necesito' : 'Nota'}:* ${appointment.notes}`);
    }
    if (appointment.answers) {
      lines.push(`📝 *Respuestas:* ${appointment.answers}`);
    }
    const photos = this.refPhotos().length;
    if (photos && withPhotoLinks && appointment.cancel_token) {
      lines.push('', `📷 *Fotos de referencia* (toca para verlas):`);
      for (let index = 0; index < photos; index += 1) {
        lines.push(this.bookingApi.referencePhotoUrl(appointment.cancel_token, index));
      }
    } else if (photos) {
      lines.push('', `📷 Les adjunto ${photos === 1 ? 'una foto' : `${photos} fotos`} de referencia.`);
    }
    if (appointment.status === 'awaiting_deposit') {
      lines.push(
        '',
        appointment.deposit_amount
          ? `💰 *Anticipo:* ${this.formatPrice(appointment.deposit_amount)} a la cuenta ${brand?.deposit_account ?? ''}. En cuanto transfiera les mando el comprobante por aquí.`
          : '💰 Quedo pendiente de la cotización y del anticipo para confirmar.',
      );
    }
    if (quote) {
      lines.push('', '¿Me pueden decir el precio? ¡Gracias!');
    }
    const manage = this.manageLink(appointment);
    if (manage) {
      lines.push('', `🔗 Ver, cambiar o cancelar la ${visit}: ${manage}`);
    }
    return lines.join('\n');
  }

  protected whatsappHref(appointment: Appointment): string | null {
    const phone = (this.brand()?.phone ?? '').replace(/\D/g, '');
    if (!phone) {
      return null;
    }
    return whatsappLink(phone, this.whatsappText(appointment, true));
  }

  /** Opción para celular: comparte las fotos como imágenes; el cliente elige el chat del negocio. */
  protected async sharePhotos(appointment: Appointment): Promise<void> {
    const files = this.refPhotos().map((data, index) => dataUrlToFile(data, `referencia-${index + 1}.jpg`));
    try {
      await navigator.share({ files, text: this.whatsappText(appointment, false) });
    } catch {
      // El cliente cerró el menú de compartir; el botón de WhatsApp con enlaces sigue disponible.
    }
  }

  protected manageLink(appointment: Appointment): string | null {
    return appointment.cancel_token && this.slug
      ? `${window.location.origin}/${this.slug}/manage/${appointment.cancel_token}`
      : null;
  }

  protected copyManage(link: string): void {
    void navigator.clipboard.writeText(link).then(() => this.manageCopied.set(true));
  }

  /** Hasta cuándo se aparta el horario sin anticipo; después el backend lo libera. */
  protected holdUntil(appointment: Appointment): string | null {
    if (!appointment.created_at) {
      return null;
    }
    const limit = new Date(appointment.created_at);
    if (Number.isNaN(limit.getTime())) {
      return null;
    }
    limit.setHours(limit.getHours() + (this.brand()?.deposit_hold_hours || 3));
    const sameDay = this.dayIso(limit) === this.minDate;
    return `${sameDay ? 'hoy' : this.dateFormat.format(limit)} a las ${this.timeFormat.format(limit)}`;
  }

  private calendarEvent(appointment: Appointment): CalendarEvent {
    const start = new Date(appointment.starts_at);
    const end = new Date(start.getTime() + (this.totalMinutes() || 60) * 60_000);
    const service = appointment.service_name || this.selectedService()?.name || 'Cita';
    const manage = this.manageLink(appointment);
    return {
      start,
      end,
      title: `${service} · ${this.brand()?.name ?? ''}`.trim(),
      location: this.brand()?.address ?? '',
      details: [
        `Con ${appointment.staff_name || this.selectedStaff()?.full_name || ''}`,
        canNavigate(this.brand()) ? `Cómo llegar: ${googleMapsUrl(this.brand()!)}` : '',
        manage ? `Ver o cambiar: ${manage}` : '',
      ]
        .filter(Boolean)
        .join('\n'),
      uid: String(appointment.cancel_token ?? appointment.id),
    };
  }

  protected googleCalendarHref(appointment: Appointment): string {
    return googleCalendarUrl(this.calendarEvent(appointment));
  }

  /** Archivo .ics con la cita y dos avisos (un día y dos horas antes). */
  /** Compartir la cita: menú del teléfono si existe; si no, WhatsApp con el texto listo. */
  protected async shareVisit(appointment: Appointment): Promise<void> {
    const text = bookingShareText({
      business: this.brand()?.name || 'el negocio',
      service: appointment.service_name || this.selectedService()?.name || '',
      when: `${this.formatDate(appointment.starts_at)} · ${this.formatTime(appointment.starts_at)}`,
      who: appointment.staff_name || this.selectedStaff()?.full_name || null,
      address: this.brand()?.address,
    });
    try {
      if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
        await navigator.share({ text });
        return;
      }
    } catch {
      // Cerró el menú de compartir: no hay nada más que hacer.
      return;
    }
    window.open(whatsappLink(null, text), '_blank', 'noopener');
  }

  protected downloadIcs(appointment: Appointment): void {
    downloadIcs(this.calendarEvent(appointment));
  }

  protected openWhatsapp(href: string): void {
    window.open(href, '_blank', 'noopener');
  }

  protected businessWhatsapp(phone: string): string {
    const text = `¡Hola${this.brand()?.name ? `, ${this.brand()!.name}` : ''}! 👋 Vi su página de reservas y tengo una pregunta:\n\n`;
    return whatsappLink(phone, text);
  }

  protected instagramHandle(value: string): string {
    const trimmed = value.trim();
    const fromUrl = trimmed.match(/instagram\.com\/([^/?#]+)/i)?.[1];
    const handle = (fromUrl ?? trimmed).replace(/^@/, '').split(/[/?#]/)[0];
    return handle ? `@${handle}` : trimmed;
  }

  private moveTo(id: number): void {
    this.step.set(id);
    this.reached.update((current) => Math.max(current, id));
    // Cada paso es una entrada del historial: "Atrás" del celular regresa un paso, no sale de la página.
    history.pushState({ ...history.state, nxStep: id }, '');
    scrollToTop();
  }

  /** Botón Atrás (o gesto) del navegador: regresa al paso anterior sin perder lo que ya eligió. */
  @HostListener('window:popstate', ['$event'])
  protected onPopState(event: PopStateEvent): void {
    if (this.confirmation()) {
      return;
    }
    const target = Number(event.state?.nxStep ?? 1);
    if (target !== this.step() && target <= this.reached()) {
      this.step.set(target);
      scrollToTop();
      if (target === 2) {
        this.loadSlots();
        this.loadOpenDays(false);
      }
    }
  }

  protected externalHref(value: string, host: string): string {
    const trimmed = value.trim();
    if (trimmed.startsWith('http')) {
      return trimmed;
    }
    return `https://${host}/${trimmed.replace(/^@/, '')}`;
  }

  private fieldError(
    name: 'client_name' | 'client_phone' | 'client_email',
    messages: Record<string, string>,
  ): string | null {
    const control = this.clientForm.controls[name];
    if (!control.touched || control.valid) {
      return null;
    }
    const errorName = Object.keys(messages).find((key) => control.hasError(key));
    return errorName ? messages[errorName] : 'Revisa este campo.';
  }
}

function todayInputValue(): string {
  const now = new Date();
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');
  return `${now.getFullYear()}-${month}-${day}`;
}

function safeColor(value: string | undefined): string {
  return value && /^#(?:[0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(value) ? value : FALLBACK_COLOR;
}

function formatSlotTime(value: string, formatter: Intl.DateTimeFormat): string {
  if (/^\d{2}:\d{2}/.test(value) && !value.includes('T')) {
    return hora12(value);
  }
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? value : formatter.format(parsed);
}

function slotHour(value: string): number {
  const clock = value.match(/(?:T|^)(\d{2}):\d{2}/);
  return clock ? Number(clock[1]) : new Date(value).getHours();
}

/** Reduce la foto hasta que pese menos de 180 KB (límite del backend), sin perder demasiado detalle. */
function shrinkImage(file: File): Promise<string | null> {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file);
    const image = new Image();
    image.onload = () => {
      URL.revokeObjectURL(url);
      for (const [side, quality] of [[1000, 0.75], [800, 0.7], [640, 0.6], [480, 0.55]] as const) {
        const scale = Math.min(1, side / Math.max(image.width, image.height));
        const canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.round(image.width * scale));
        canvas.height = Math.max(1, Math.round(image.height * scale));
        canvas.getContext('2d')?.drawImage(image, 0, 0, canvas.width, canvas.height);
        const data = canvas.toDataURL('image/jpeg', quality);
        if (data.length <= 180000) {
          resolve(data);
          return;
        }
      }
      resolve(null);
    };
    image.onerror = () => {
      URL.revokeObjectURL(url);
      resolve(null);
    };
    image.src = url;
  });
}

function dataUrlToFile(data: string, name: string): File {
  const [header, body] = data.split(',');
  const type = header.match(/data:([^;]+)/)?.[1] ?? 'image/jpeg';
  const bytes = Uint8Array.from(atob(body), (char) => char.charCodeAt(0));
  return new File([bytes], name, { type });
}

function canShareImages(): boolean {
  try {
    return (
      typeof navigator !== 'undefined' &&
      typeof navigator.canShare === 'function' &&
      navigator.canShare({ files: [new File([''], 'foto.jpg', { type: 'image/jpeg' })] })
    );
  } catch {
    return false;
  }
}

/** Fecha local "flotante" (sin zona) para calendarios: 20261016T093000. */
function scrollToTop(): void {
  if (typeof window !== 'undefined') {
    window.scrollTo({ top: 0, behavior: scrollBehavior() });
  }
}

function readError(error: unknown, fallback: string): string {
  if (error instanceof HttpErrorResponse) {
    const detail = error.error?.detail;
    if (typeof detail === 'string' && detail.trim() && detail !== 'Not Found') {
      return detail;
    }
  }
  return fallback;
}
