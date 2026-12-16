import React, { useState, useEffect } from 'react';
import { useLidacta } from '../context/LidactaContext';
import { CompanyContext, UserProfile } from '../types/lidacta';
import {
  X,
  UserPlus,
  Pencil,
  Eye,
  AlertTriangle,
  Building2,
  Briefcase,
  Mail,
  User,
  Phone,
  ShieldCheck,
  CheckCircle2,
  Check,
  Layers,
  Copy,
  Send,
  UserX,
} from 'lucide-react';
import { safeString } from '../utils/safeError';
import { resolveCompanyContext } from '../utils/companyContext';

interface AddUserModalProps {
  isOpen: boolean;
  onClose: () => void;
  companies: CompanyContext[];
}

export const AddUserModal: React.FC<AddUserModalProps> = ({ isOpen, onClose, companies }) => {
  const { createInvitationV2, allUsers } = useLidacta();

  const [email, setEmail] = useState('');
  const [role, setRole] = useState<'leader' | 'hr'>('leader');
  const [companyId, setCompanyId] = useState(companies[0]?.id || '');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [validationError, setValidationError] = useState<string | null>(null);
  const [createdInvite, setCreatedInvite] = useState<{
    email: string;
    role: 'leader' | 'hr';
    inviteUrl: string;
    token: string;
    emailSent: boolean;
    emailId?: string;
    emailErrorCode?: string;
    emailError?: string;
  } | null>(null);
  const [copiedLink, setCopiedLink] = useState(false);

  useEffect(() => {
    if (isOpen) {
      setEmail('');
      setRole('leader');
      setCompanyId(companies[0]?.id || '');
      setValidationError(null);
      setIsSubmitting(false);
      setCreatedInvite(null);
      setCopiedLink(false);
    }
  }, [isOpen, companies]);

  if (!isOpen) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setValidationError(null);

    const cleanEmail = email.trim().toLowerCase();
    if (!cleanEmail || !cleanEmail.includes('@') || !cleanEmail.includes('.')) {
      setValidationError('Por favor ingresa un correo electrónico corporativo válido.');
      return;
    }

    const exists = allUsers.some((u) => u.email.toLowerCase() === cleanEmail);
    if (exists) {
      setValidationError('Ya existe un usuario registrado con este correo electrónico.');
      return;
    }

    const resolution = resolveCompanyContext({
      companyId,
      companies,
    });
    if (resolution.status !== 'resolved' || !resolution.company) {
      setValidationError('Selecciona una empresa registrada en el catálogo para emitir la invitación.');
      return;
    }

    setIsSubmitting(true);
    try {
      const res = await createInvitationV2({
        companyId: resolution.company.id,
        email: cleanEmail,
        role,
      });

      if (res.success && res.invitation) {
        const origin = typeof window !== 'undefined' ? window.location.origin : '';
        const invitePath =
          res.invitationPath ||
          (res.invitationToken ? `/?inviteToken=${encodeURIComponent(res.invitationToken)}` : '');
        const resolvedUrl =
          res.invitationUrl || (invitePath ? `${origin}${invitePath}` : '');
        setCreatedInvite({
          email: res.invitation.email,
          role: res.invitation.role,
          inviteUrl: resolvedUrl,
          token: res.invitationToken || '',
          emailSent: res.emailSent === true,
          emailId: res.emailId,
          emailErrorCode: res.emailErrorCode,
          emailError: res.emailError,
        });
      } else if (res.message) {
        setValidationError(res.message);
      }
    } catch (err: any) {
      setValidationError(err?.message || 'Error inesperado al generar la invitación.');
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleCopyInvite = async () => {
    if (!createdInvite?.inviteUrl) return;
    try {
      await navigator.clipboard.writeText(createdInvite.inviteUrl);
      setCopiedLink(true);
      setTimeout(() => setCopiedLink(false), 2500);
    } catch {}
  };

  return (
    <div className="fixed inset-0 z-50 overflow-y-auto bg-[#2D1B4E]/60 backdrop-blur-xs flex items-center justify-center p-3 sm:p-4 animate-in fade-in">
      <div className="bg-white border border-[#493447]/20 rounded-2xl max-w-lg w-full shadow-2xl p-5 sm:p-7 space-y-4 max-h-[92vh] overflow-y-auto my-auto">
        <div className="flex items-center justify-between border-b border-[#493447]/10 pb-3">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-[#BF3A1B]/10 text-[#BF3A1B] flex items-center justify-center shrink-0">
              <UserPlus className="w-5 h-5" />
            </div>
            <div>
              <h2 className="font-heading font-extrabold text-base sm:text-lg text-[#2D1B4E]">
                Invitar Usuario (V2)
              </h2>
              <p className="text-[11px] text-[#4A3F55]/70">
                Emite una invitación de un solo uso (30 días) reservando cupo comercial
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="min-h-[44px] min-w-[44px] flex items-center justify-center text-[#4A3F55] hover:text-[#2D1B4E] rounded-xl cursor-pointer transition-colors"
            title="Cerrar"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {validationError && (
          <div className="p-3 bg-red-50 border border-red-200 text-red-700 rounded-xl text-xs flex items-center gap-2 animate-in fade-in">
            <AlertTriangle className="w-4 h-4 shrink-0 text-red-600" />
            <span>{safeString(validationError)}</span>
          </div>
        )}

        {createdInvite ? (
          <div className="space-y-4 text-xs animate-in fade-in">
            <div className="p-4 bg-emerald-50 border border-emerald-200 rounded-xl space-y-2.5">
              <div className="flex items-center gap-2 font-bold text-emerald-900">
                <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                <span>Invitación generada para {createdInvite.email}</span>
              </div>

              {createdInvite.emailSent ? (
                <div className="p-2.5 bg-white/80 border border-emerald-200 rounded-lg flex items-start gap-2 text-[11px] text-emerald-900">
                  <Mail className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
                  <span>
                    Correo de invitación enviado correctamente a <strong>{createdInvite.email}</strong>.
                  </span>
                </div>
              ) : (
                <div className="p-2.5 bg-amber-50 border border-amber-300 rounded-lg flex items-start gap-2 text-[11px] text-amber-950">
                  <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                  <div className="space-y-0.5">
                    <p className="font-semibold">
                      No fue posible enviar el correo automático a {createdInvite.email}; el enlace sigue disponible abajo para copiarlo.
                    </p>
                    {createdInvite.emailError && (
                      <p className="text-[10px] text-amber-900/80">{safeString(createdInvite.emailError)}</p>
                    )}
                  </div>
                </div>
              )}

              <p className="text-[11px] text-emerald-800">
                Comparte este enlace único para que el usuario ({createdInvite.role === 'hr' ? 'RH' : 'Líder'}) cree su contraseña y active su cuenta:
              </p>
              {createdInvite.inviteUrl && (
                <div className="flex items-center gap-2 pt-1">
                  <input
                    type="text"
                    readOnly
                    value={createdInvite.inviteUrl}
                    className="flex-1 px-2.5 py-2 bg-white border border-emerald-300 rounded-lg font-mono text-[11px] text-[#2D1B4E]"
                  />
                  <button
                    type="button"
                    onClick={handleCopyInvite}
                    className="min-h-[38px] px-3 py-1.5 bg-[#2D1B4E] hover:bg-[#3D2666] text-white font-bold rounded-lg flex items-center gap-1.5 cursor-pointer shrink-0"
                  >
                    <Copy className="w-3.5 h-3.5" />
                    <span>{copiedLink ? 'Copiado' : 'Copiar'}</span>
                  </button>
                </div>
              )}
              {createdInvite.token && (
                <p className="text-[10px] text-emerald-900/75 font-mono break-all">
                  Token: {createdInvite.token}
                </p>
              )}
            </div>

            <div className="flex items-center justify-end gap-2 pt-2 border-t border-[#493447]/10">
              <button
                type="button"
                onClick={() => {
                  setCreatedInvite(null);
                  setEmail('');
                }}
                className="min-h-[42px] px-4 py-2 border border-[#493447]/20 text-[#2D1B4E] font-bold rounded-xl cursor-pointer"
              >
                Generar otra invitación
              </button>
              <button
                type="button"
                onClick={onClose}
                className="min-h-[42px] px-5 py-2 bg-[#BF3A1B] hover:bg-[#a63014] text-white font-bold rounded-xl cursor-pointer"
              >
                Listo
              </button>
            </div>
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="space-y-4 text-xs">
            <div className="space-y-1.5">
              <label className="font-bold text-[#2D1B4E] block">
                Rol de la Invitación *
              </label>
              <div className="grid grid-cols-2 gap-2">
                {[
                  { id: 'leader', label: 'Líder', desc: 'Acompañamiento 1:1' },
                  { id: 'hr', label: 'Recursos Humanos', desc: 'Métricas organizacionales' },
                ].map((r) => (
                  <button
                    type="button"
                    key={r.id}
                    onClick={() => setRole(r.id as 'leader' | 'hr')}
                    className={`min-h-[48px] p-2.5 rounded-xl border text-center transition-all cursor-pointer flex flex-col items-center justify-center ${
                      role === r.id
                        ? 'bg-[#2D1B4E] text-white border-[#2D1B4E] shadow-xs'
                        : 'bg-[#FFF7EF]/60 text-[#4A3F55] border-[#493447]/10 hover:border-[#BF3A1B]'
                    }`}
                  >
                    <span className="font-bold text-xs">{r.label}</span>
                    <span className={`text-[9px] ${role === r.id ? 'text-white/70' : 'text-[#4A3F55]/60'}`}>
                      {r.desc}
                    </span>
                  </button>
                ))}
              </div>
            </div>

            <div className="space-y-3">
              <div className="space-y-1">
                <label className="font-bold text-[#2D1B4E] flex items-center gap-1.5">
                  <Mail className="w-3.5 h-3.5 text-[#BF3A1B]" />
                  Correo Electrónico Corporativo *
                </label>
                <input
                  type="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="lider@empresa.com"
                  className="w-full p-2.5 min-h-[44px] bg-[#FFF7EF]/50 border border-[#493447]/15 rounded-xl text-xs text-[#2D1B4E] focus:outline-hidden focus:border-[#BF3A1B] focus:ring-1 focus:ring-[#BF3A1B]"
                />
              </div>

              <div className="space-y-1">
                <label className="font-bold text-[#2D1B4E] flex items-center gap-1.5">
                  <Building2 className="w-3.5 h-3.5 text-[#BF3A1B]" />
                  Empresa Asignada *
                </label>
                <select
                  value={companyId}
                  onChange={(e) => setCompanyId(e.target.value)}
                  className="w-full p-2.5 min-h-[44px] bg-[#FFF7EF]/50 border border-[#493447]/15 rounded-xl text-xs text-[#2D1B4E] focus:outline-hidden focus:border-[#BF3A1B]"
                >
                  {companies.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="pt-3 border-t border-[#493447]/10 flex flex-col-reverse sm:flex-row items-center justify-end gap-2.5">
              <button
                type="button"
                onClick={onClose}
                disabled={isSubmitting}
                className="w-full sm:w-auto min-h-[44px] px-4 py-2 border border-[#493447]/20 text-[#4A3F55] hover:text-[#2D1B4E] hover:bg-slate-50 font-bold rounded-xl transition-colors cursor-pointer"
              >
                Cancelar
              </button>
              <button
                type="submit"
                disabled={isSubmitting}
                className="w-full sm:w-auto min-h-[44px] px-6 py-2 bg-[#BF3A1B] hover:bg-[#a63014] text-white font-bold rounded-xl shadow-xs transition-colors cursor-pointer flex items-center justify-center gap-2 active:scale-98 disabled:opacity-50"
              >
                {isSubmitting ? (
                  <span>Generando invitación...</span>
                ) : (
                  <>
                    <Send className="w-4 h-4" />
                    <span>Generar Invitación</span>
                  </>
                )}
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
};

interface EditUserModalProps {
  user: UserProfile | null;
  onClose: () => void;
  companies: CompanyContext[];
}

export const EditUserModal: React.FC<EditUserModalProps> = ({ user, onClose, companies }) => {
  const { updateUser, allUsers } = useLidacta();

  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [position, setPosition] = useState('');
  const [area, setArea] = useState('');
  const [whatsapp, setWhatsapp] = useState('');
  const [status, setStatus] = useState<'active' | 'inactive'>('active');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [validationError, setValidationError] = useState<string | null>(null);

  useEffect(() => {
    if (user) {
      setName(user.name || '');
      setEmail(user.email || '');
      setPosition(user.position || '');
      setArea(user.area || '');
      setWhatsapp(user.whatsapp || '');
      setStatus(user.status || 'active');
      setValidationError(null);
      setIsSubmitting(false);
    }
  }, [user, companies]);

  if (!user) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setValidationError(null);

    const cleanName = name.trim();
    const cleanEmail = email.trim().toLowerCase();

    if (!cleanName) {
      setValidationError('El nombre completo es obligatorio.');
      return;
    }

    if (!cleanEmail || !cleanEmail.includes('@') || !cleanEmail.includes('.')) {
      setValidationError('Por favor ingresa un correo electrónico válido.');
      return;
    }

    // Check email uniqueness if changed
    if (cleanEmail !== user.email.toLowerCase()) {
      const duplicate = allUsers.some(
        (u) => u.id !== user.id && u.email.toLowerCase() === cleanEmail
      );
      if (duplicate) {
        setValidationError('Otro usuario ya tiene registrado este correo electrónico.');
        return;
      }
    }

    setIsSubmitting(true);
    try {
      const updates: Partial<UserProfile> = {
        name: cleanName,
        email: user.email,
        position: position.trim() || user.position,
        area: area.trim(),
        whatsapp: whatsapp.trim(),
        status,
      };

      const res = await updateUser(user.id, updates);
      if (res.success) {
        onClose();
      } else if (res.message) {
        setValidationError(res.message);
      }
    } catch (err: any) {
      setValidationError(err?.message || 'Error al actualizar usuario.');
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 overflow-y-auto bg-[#2D1B4E]/60 backdrop-blur-xs flex items-center justify-center p-3 sm:p-4 animate-in fade-in">
      <div className="bg-white border border-[#493447]/20 rounded-2xl max-w-lg w-full shadow-2xl p-5 sm:p-7 space-y-4 max-h-[92vh] overflow-y-auto my-auto">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-[#493447]/10 pb-3">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-[#2D1B4E]/10 text-[#2D1B4E] flex items-center justify-center shrink-0">
              <Pencil className="w-5 h-5 text-[#2D1B4E]" />
            </div>
            <div>
              <h2 className="font-heading font-extrabold text-base sm:text-lg text-[#2D1B4E]">
                Editar Usuario
              </h2>
              <p className="text-[11px] text-[#4A3F55]/70 truncate max-w-[280px]">
                {user.name} ({user.email})
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="min-h-[44px] min-w-[44px] flex items-center justify-center text-[#4A3F55] hover:text-[#2D1B4E] rounded-xl cursor-pointer transition-colors"
            title="Cerrar"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Validation error */}
        {validationError && (
          <div className="p-3 bg-red-50 border border-red-200 text-red-700 rounded-xl text-xs flex items-center gap-2 animate-in fade-in">
            <AlertTriangle className="w-4 h-4 shrink-0 text-red-600" />
            <span>{safeString(validationError)}</span>
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-4 text-xs">
          <div className="space-y-1.5">
            <label className="font-bold text-[#2D1B4E] block">
              Rol / Empresa asignada (fijos en V2):
            </label>
            <div className="p-2.5 bg-[#FFF7EF]/80 border border-[#493447]/15 rounded-xl flex items-center justify-between">
              <span className="font-bold text-[#2D1B4E] uppercase">{user.role}</span>
              <span className="text-[11px] text-[#4A3F55]">
                El rol y la empresa no cambian desde este formulario
              </span>
            </div>
          </div>

          {/* General inputs */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="sm:col-span-2 space-y-1">
              <label className="font-bold text-[#2D1B4E] flex items-center gap-1.5">
                <User className="w-3.5 h-3.5 text-[#BF3A1B]" />
                Nombre Completo *
              </label>
              <input
                type="text"
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
                className="w-full p-2.5 min-h-[44px] bg-[#FFF7EF]/50 border border-[#493447]/15 rounded-xl text-xs text-[#2D1B4E] focus:outline-hidden focus:border-[#BF3A1B]"
              />
            </div>

            <div className="sm:col-span-2 space-y-1">
              <label className="font-bold text-[#2D1B4E] flex items-center gap-1.5">
                <Mail className="w-3.5 h-3.5 text-[#BF3A1B]" />
                Correo Electrónico (Identificador V2)
              </label>
              <input
                type="email"
                readOnly
                value={email}
                className="w-full p-2.5 min-h-[44px] bg-slate-50 border border-[#493447]/15 rounded-xl text-xs text-[#4A3F55]"
              />
            </div>

            <div className="sm:col-span-2 space-y-1">
              <label className="font-bold text-[#2D1B4E] flex items-center gap-1.5">
                <Building2 className="w-3.5 h-3.5 text-[#BF3A1B]" />
                Empresa Asignada
              </label>
              <input
                type="text"
                readOnly
                value={
                  companies.find((c) => c.id === user.companyId)?.name ||
                  user.companyName ||
                  user.companyId
                }
                className="w-full p-2.5 min-h-[44px] bg-slate-50 border border-[#493447]/15 rounded-xl text-xs text-[#4A3F55]"
              />
            </div>

            <div className="space-y-1">
              <label className="font-bold text-[#2D1B4E] flex items-center gap-1.5">
                <Briefcase className="w-3.5 h-3.5 text-[#BF3A1B]" />
                Puesto *
              </label>
              <input
                type="text"
                required
                value={position}
                onChange={(e) => setPosition(e.target.value)}
                className="w-full p-2.5 min-h-[44px] bg-[#FFF7EF]/50 border border-[#493447]/15 rounded-xl text-xs text-[#2D1B4E] focus:outline-hidden focus:border-[#BF3A1B]"
              />
            </div>

            <div className="space-y-1">
              <label className="font-bold text-[#2D1B4E] flex items-center gap-1.5">
                <Layers className="w-3.5 h-3.5 text-[#BF3A1B]" />
                Área / Departamento
              </label>
              <input
                type="text"
                value={area}
                onChange={(e) => setArea(e.target.value)}
                className="w-full p-2.5 min-h-[44px] bg-[#FFF7EF]/50 border border-[#493447]/15 rounded-xl text-xs text-[#2D1B4E] focus:outline-hidden focus:border-[#BF3A1B]"
              />
            </div>

            <div className="space-y-1 sm:col-span-2">
              <label className="font-bold text-[#2D1B4E] flex items-center gap-1.5">
                <Phone className="w-3.5 h-3.5 text-[#BF3A1B]" />
                Teléfono / WhatsApp
              </label>
              <input
                type="tel"
                value={whatsapp}
                onChange={(e) => setWhatsapp(e.target.value)}
                className="w-full p-2.5 min-h-[44px] bg-[#FFF7EF]/50 border border-[#493447]/15 rounded-xl text-xs text-[#2D1B4E] focus:outline-hidden focus:border-[#BF3A1B]"
              />
            </div>

            {/* Status Switcher */}
            <div className="sm:col-span-2 space-y-1.5 pt-1">
              <label className="font-bold text-[#2D1B4E] block">Estado de la Cuenta:</label>
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => setStatus('active')}
                  className={`min-h-[44px] p-2.5 rounded-xl border flex items-center justify-center gap-2 font-bold cursor-pointer transition-all ${
                    status === 'active'
                      ? 'bg-emerald-50 text-emerald-800 border-emerald-400 shadow-xs ring-1 ring-emerald-300'
                      : 'bg-white text-[#4A3F55] border-[#493447]/15 hover:border-emerald-300'
                  }`}
                >
                  <span className="w-2.5 h-2.5 rounded-full bg-emerald-500" />
                  <span>Activo (Con Acceso)</span>
                </button>
                <button
                  type="button"
                  onClick={() => setStatus('inactive')}
                  className={`min-h-[44px] p-2.5 rounded-xl border flex items-center justify-center gap-2 font-bold cursor-pointer transition-all ${
                    status === 'inactive'
                      ? 'bg-amber-50 text-amber-900 border-amber-400 shadow-xs ring-1 ring-amber-300'
                      : 'bg-white text-[#4A3F55] border-[#493447]/15 hover:border-amber-300'
                  }`}
                >
                  <span className="w-2.5 h-2.5 rounded-full bg-amber-500" />
                  <span>Inactivo (Pausado)</span>
                </button>
              </div>
            </div>

          </div>

          {/* Action buttons */}
          <div className="pt-3 border-t border-[#493447]/10 flex flex-col-reverse sm:flex-row items-center justify-end gap-2.5">
            <button
              type="button"
              onClick={onClose}
              disabled={isSubmitting}
              className="w-full sm:w-auto min-h-[44px] px-4 py-2 border border-[#493447]/20 text-[#4A3F55] hover:text-[#2D1B4E] hover:bg-slate-50 font-bold rounded-xl transition-colors cursor-pointer"
            >
              Cancelar
            </button>
            <button
              type="submit"
              disabled={isSubmitting}
              className="w-full sm:w-auto min-h-[44px] px-6 py-2 bg-[#2D1B4E] hover:bg-[#3D2569] text-white font-bold rounded-xl shadow-xs transition-colors cursor-pointer flex items-center justify-center gap-2 active:scale-98 disabled:opacity-50"
            >
              {isSubmitting ? (
                <span>Guardando Cambios...</span>
              ) : (
                <>
                  <Check className="w-4 h-4" />
                  <span>Guardar Cambios</span>
                </>
              )}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};

interface DeleteUserModalProps {
  user: UserProfile | null;
  onClose: () => void;
}

export const DeleteUserModal: React.FC<DeleteUserModalProps> = ({ user, onClose }) => {
  const { deleteUser } = useLidacta();
  const [isDeleting, setIsDeleting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  if (!user) return null;

  const isProtectedAdmin = user.id === 'user_admin_tania';

  const handleConfirmDelete = async () => {
    if (isProtectedAdmin) {
      setErrorMsg('No es posible eliminar la cuenta principal de administración (Tania Padierna).');
      return;
    }

    setIsDeleting(true);
    setErrorMsg(null);
    try {
      const res = await deleteUser(user.id);
      if (res.success) {
        onClose();
      } else if (res.message) {
        setErrorMsg(res.message);
      }
    } catch (err: any) {
      setErrorMsg(err?.message || 'Error al eliminar usuario');
    } finally {
      setIsDeleting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 overflow-y-auto bg-[#2D1B4E]/60 backdrop-blur-xs flex items-center justify-center p-3 sm:p-4 animate-in fade-in">
      <div className="bg-white border border-[#493447]/20 rounded-2xl max-w-md w-full shadow-2xl p-5 sm:p-7 space-y-4 my-auto">
        <div className="flex items-start gap-3">
          <div className="w-10 h-10 rounded-2xl bg-red-100 text-red-600 flex items-center justify-center shrink-0">
            <UserX className="w-5 h-5" />
          </div>
          <div>
            <h2 className="font-heading font-extrabold text-base sm:text-lg text-[#2D1B4E]">
              ¿Desactivar acceso de este usuario?
            </h2>
            <p className="text-xs text-[#4A3F55]/70 mt-0.5">
              La cuenta pasará a estado inactivo, se revocarán todas sus sesiones activas y se liberará su cupo comercial conservando el historial.
            </p>
          </div>
        </div>

        <div className="p-3.5 bg-[#FFF7EF] border border-[#FFD3BF] rounded-xl space-y-1 text-xs">
          <div className="flex items-center justify-between">
            <span className="font-extrabold text-[#2D1B4E]">{user.name}</span>
            <span className="px-2 py-0.5 rounded text-[10px] font-bold uppercase bg-[#FFD3BF] text-[#BF3A1B]">
              {user.role}
            </span>
          </div>
          <p className="text-[#4A3F55]">{user.email}</p>
          <p className="text-[11px] text-[#4A3F55]/70">
            {user.companyName} · {user.position}
          </p>
        </div>

        {errorMsg && (
          <div className="p-3 bg-red-50 border border-red-200 text-red-700 rounded-xl text-xs flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0 text-red-600" />
            <span>{safeString(errorMsg)}</span>
          </div>
        )}

        {isProtectedAdmin ? (
          <div className="p-3 bg-amber-50 border border-amber-200 text-amber-800 rounded-xl text-xs flex items-center gap-2">
            <ShieldCheck className="w-4 h-4 shrink-0 text-amber-600" />
            <span>Esta cuenta es la administradora central de Lidacta y está protegida contra desactivación.</span>
          </div>
        ) : null}

        <div className="pt-2 flex flex-col-reverse sm:flex-row items-center justify-end gap-2.5">
          <button
            type="button"
            onClick={onClose}
            disabled={isDeleting}
            className="w-full sm:w-auto min-h-[44px] px-4 py-2 border border-[#493447]/20 text-[#4A3F55] hover:text-[#2D1B4E] hover:bg-slate-50 font-bold rounded-xl transition-colors cursor-pointer"
          >
            Cancelar
          </button>
          {!isProtectedAdmin && (
            <button
              type="button"
              onClick={handleConfirmDelete}
              disabled={isDeleting}
              className="w-full sm:w-auto min-h-[44px] px-5 py-2 bg-red-600 hover:bg-red-700 text-white font-bold rounded-xl shadow-xs transition-colors cursor-pointer flex items-center justify-center gap-2 active:scale-98 disabled:opacity-50"
            >
              {isDeleting ? (
                <span>Desactivando cuenta...</span>
              ) : (
                <>
                  <UserX className="w-4 h-4" />
                  <span>Confirmar Desactivación</span>
                </>
              )}
            </button>
          )}
        </div>
      </div>
    </div>
  );
};

interface ViewUserModalProps {
  user: UserProfile | null;
  onClose: () => void;
  onEdit?: (user: UserProfile) => void;
}

export const ViewUserModal: React.FC<ViewUserModalProps> = ({
  user,
  onClose,
  onEdit,
}) => {
  if (!user) return null;

  const initials = user.name
    .split(' ')
    .filter(Boolean)
    .map((n) => n[0])
    .slice(0, 2)
    .join('')
    .toUpperCase();

  const isActive = (user.status || 'active') === 'active';
  const isProfileComplete = Boolean(user.isProfileCompleted || user.isProfileComplete);
  const formattedCreationDate = user.createdAt
    ? new Date(user.createdAt).toLocaleDateString('es-MX', {
        year: 'numeric',
        month: 'long',
        day: 'numeric',
      })
    : 'No registrada';

  return (
    <div className="fixed inset-0 z-50 overflow-y-auto bg-[#2D1B4E]/60 backdrop-blur-xs flex items-center justify-center p-3 sm:p-4 animate-in fade-in">
      <div className="bg-white border border-[#493447]/20 rounded-2xl max-w-lg w-full shadow-2xl p-5 sm:p-7 space-y-5 max-h-[92vh] overflow-y-auto my-auto">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-[#493447]/10 pb-3">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-[#2D1B4E]/10 text-[#2D1B4E] flex items-center justify-center shrink-0">
              <Eye className="w-5 h-5 text-[#2D1B4E]" />
            </div>
            <div>
              <h2 className="font-heading font-extrabold text-base sm:text-lg text-[#2D1B4E]">
                Ficha Detallada de Usuario
              </h2>
              <p className="text-[11px] text-[#4A3F55]/70">
                Información de perfil registrada en la Base de Datos Central
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="w-8 h-8 rounded-lg hover:bg-[#FFF7EF] text-[#4A3F55] hover:text-[#2D1B4E] flex items-center justify-center transition-colors cursor-pointer"
            title="Cerrar ficha"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* User Card Hero */}
        <div className="p-4 bg-[#FFF7EF]/70 rounded-2xl border border-[#493447]/10 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="w-12 h-12 rounded-full bg-[#2D1B4E] text-[#FFF7EF] font-bold text-sm flex items-center justify-center shrink-0 shadow-xs">
              {initials}
            </div>
            <div>
              <h3 className="font-bold text-sm sm:text-base text-[#2D1B4E]">
                {user.name}
              </h3>
              <p className="text-xs text-[#4A3F55]/80">{user.email}</p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-1.5 sm:self-start">
            <span
              className={`px-2 py-0.5 rounded text-[10px] font-bold uppercase ${
                user.role === 'admin'
                  ? 'bg-[#F7B538] text-[#2D1B4E]'
                  : user.role === 'hr'
                  ? 'bg-[#C9BDF2] text-[#2D1B4E]'
                  : 'bg-[#FFD3BF] text-[#BF3A1B]'
              }`}
            >
              {user.role}
            </span>

            {isActive ? (
              <span className="inline-flex items-center gap-1 text-[10px] font-bold text-emerald-700 bg-emerald-50 px-2 py-0.5 rounded-full border border-emerald-200">
                <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" />
                Activo
              </span>
            ) : (
              <span className="inline-flex items-center gap-1 text-[10px] font-bold text-amber-900 bg-amber-50 px-2 py-0.5 rounded-full border border-amber-200">
                <span className="w-1.5 h-1.5 rounded-full bg-amber-500" />
                Inactivo
              </span>
            )}
          </div>
        </div>

        {/* Profile Completion Status Banner */}
        <div
          className={`p-3 rounded-xl border text-xs flex items-center justify-between gap-2 ${
            isProfileComplete
              ? 'bg-emerald-50/70 border-emerald-200 text-emerald-900'
              : 'bg-amber-50/70 border-amber-200 text-amber-900'
          }`}
        >
          <div className="flex items-center gap-2">
            {isProfileComplete ? (
              <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
            ) : (
              <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />
            )}
            <span className="font-semibold text-[11px]">
              {isProfileComplete
                ? 'Perfil de liderazgo completado y validado'
                : 'Perfil pendiente de completar (se completa automáticamente al iniciar sesión)'}
            </span>
          </div>
        </div>

        {/* Detailed Fields Grid (Read-Only) */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
          <div className="p-3 bg-white border border-[#493447]/10 rounded-xl space-y-1">
            <span className="text-[10px] font-bold uppercase tracking-wider text-[#4A3F55]/60 flex items-center gap-1">
              <Building2 className="w-3 h-3 text-[#BF3A1B]" /> Empresa
            </span>
            <p className="font-semibold text-[#2D1B4E] text-xs sm:text-sm">
              {user.companyName || 'Sin especificar'}
            </p>
          </div>

          <div className="p-3 bg-white border border-[#493447]/10 rounded-xl space-y-1">
            <span className="text-[10px] font-bold uppercase tracking-wider text-[#4A3F55]/60 flex items-center gap-1">
              <Briefcase className="w-3 h-3 text-[#BF3A1B]" /> Puesto
            </span>
            <p className="font-semibold text-[#2D1B4E] text-xs sm:text-sm">
              {user.position || 'Sin especificar'}
            </p>
          </div>

          <div className="p-3 bg-white border border-[#493447]/10 rounded-xl space-y-1">
            <span className="text-[10px] font-bold uppercase tracking-wider text-[#4A3F55]/60 flex items-center gap-1">
              <Layers className="w-3 h-3 text-[#BF3A1B]" /> Área / Departamento
            </span>
            <p className="font-medium text-[#2D1B4E]">
              {user.area || 'Sin especificar'}
            </p>
          </div>

          <div className="p-3 bg-white border border-[#493447]/10 rounded-xl space-y-1">
            <span className="text-[10px] font-bold uppercase tracking-wider text-[#4A3F55]/60 flex items-center gap-1">
              <Phone className="w-3 h-3 text-[#BF3A1B]" /> WhatsApp / Teléfono
            </span>
            <p className="font-medium text-[#2D1B4E] tabular-nums">
              {user.whatsapp || 'No registrado'}
            </p>
          </div>

          <div className="p-3 bg-white border border-[#493447]/10 rounded-xl space-y-1">
            <span className="text-[10px] font-bold uppercase tracking-wider text-[#4A3F55]/60 flex items-center gap-1">
              <User className="w-3 h-3 text-[#BF3A1B]" /> Personas a Cargo
            </span>
            <p className="font-medium text-[#2D1B4E]">
              {user.directReports !== undefined ? `${user.directReports} colaboradores directos` : 'No especificado'}
            </p>
          </div>

          <div className="p-3 bg-white border border-[#493447]/10 rounded-xl space-y-1">
            <span className="text-[10px] font-bold uppercase tracking-wider text-[#4A3F55]/60 flex items-center gap-1">
              <Mail className="w-3 h-3 text-[#BF3A1B]" /> Correo Electrónico
            </span>
            <p className="font-medium text-[#2D1B4E] break-all">
              {user.email}
            </p>
          </div>

          <div className="p-3 bg-white border border-[#493447]/10 rounded-xl space-y-1 sm:col-span-2">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-1 text-[11px] text-[#4A3F55]/70">
              <span>ID de Base de Datos: <code className="font-mono text-[#2D1B4E]">{user.id}</code></span>
              <span>Registrado el: <strong>{formattedCreationDate}</strong></span>
            </div>
          </div>
        </div>

        {/* Modal Footer Actions */}
        <div className="pt-2 flex flex-col-reverse sm:flex-row items-center justify-end gap-2.5 border-t border-[#493447]/10">
          <button
            type="button"
            onClick={onClose}
            className="w-full sm:w-auto min-h-[44px] px-4 py-2 border border-[#493447]/20 text-[#4A3F55] hover:text-[#2D1B4E] hover:bg-slate-50 font-bold rounded-xl transition-colors cursor-pointer text-xs"
          >
            Cerrar
          </button>

          {onEdit && (
            <button
              type="button"
              onClick={() => onEdit(user)}
              className="w-full sm:w-auto min-h-[44px] px-4 py-2 bg-[#BF3A1B] hover:bg-[#a63014] text-white font-bold rounded-xl shadow-xs transition-colors cursor-pointer flex items-center justify-center gap-1.5 active:scale-95 text-xs"
            >
              <Pencil className="w-3.5 h-3.5" />
              <span>Editar Perfil</span>
            </button>
          )}
        </div>
      </div>
    </div>
  );
};
