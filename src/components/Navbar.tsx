import React, { useState } from 'react';
import { filterVisibleNotificationsForUi, useLidacta } from '../context/LidactaContext';
import {
  Bell,
  Mail,
  ShieldCheck,
  User,
  ChevronDown,
  Sparkles,
  LogOut,
  UserCheck,
  Building2,
  Briefcase,
  Phone,
  Users,
} from 'lucide-react';

export const Navbar: React.FC = () => {
  const {
    currentUser,
    allUsers,
    switchUser,
    notifications,
    unreadNotificationsCount,
    markNotificationsAsRead,
    openEmailDrawer,
    openProfileModal,
    openLeaderProfileModal,
    logout,
  } = useLidacta();

  const [showUserDropdown, setShowUserDropdown] = useState(false);
  const [showNotificationsDropdown, setShowNotificationsDropdown] = useState(false);

  const roleLabels: Record<string, string> = {
    leader: 'Líder',
    hr: 'Recursos Humanos',
    admin: 'Administradora (Creadora)',
  };

  const roleBadges: Record<string, { bg: string; text: string }> = {
    leader: { bg: 'bg-[#FFD3BF] text-[#BF3A1B]', text: 'Líder' },
    hr: { bg: 'bg-[#C9BDF2] text-[#2D1B4E]', text: 'Recursos Humanos' },
    admin: { bg: 'bg-[#F7B538] text-[#2D1B4E]', text: 'Administrador' },
  };

  return (
    <header className="sticky top-0 z-40 bg-[#2D1B4E] text-white shadow-md border-b border-white/10 no-print">
      <div className="w-full max-w-screen-xl mx-auto px-3 sm:px-6 lg:px-8 min-h-20 md:min-h-24 py-2.5 sm:py-3 flex items-center justify-between gap-3 sm:gap-6">
        {/* Zone 1: Brand Logo */}
        <div className="flex items-center shrink-0">
          <img
            src="/logo.svg"
            alt="Lidacta - Desarrollo de Liderazgo en Acción"
            className="h-12 sm:h-14 md:h-16 lg:h-20 w-auto object-contain select-none transition-all"
          />
        </div>

        {/* Zone 2: Confidentiality & Context Status */}
        <div className="hidden lg:flex items-center gap-2 px-3.5 py-1.5 bg-white/10 border border-white/15 rounded-full text-xs text-[#FFF7EF]">
          <ShieldCheck className="w-3.5 h-3.5 text-[#F7B538] shrink-0" />
          <span className="whitespace-nowrap font-medium text-white">Espacio 100% Confidencial</span>
          <span className="text-white/40">·</span>
          <span className="font-semibold text-[#FFD3BF] truncate max-w-[180px]">
            {currentUser.companyName}
          </span>
        </div>

        {/* Zone 3: Actions & User Switcher */}
        <div className="flex items-center gap-1.5 sm:gap-3 shrink-0">
          {/* Email Simulator Button: Visible strictly for Admin role only */}
          {currentUser.role === 'admin' && (
            <button
              onClick={() => openEmailDrawer()}
              title="Ver bandeja de correos transaccionales simulados"
              className="min-h-[44px] flex items-center gap-1.5 px-3 py-2 text-xs font-semibold text-white bg-white/10 hover:bg-white/20 border border-white/20 rounded-xl transition-colors whitespace-nowrap cursor-pointer shadow-xs active:scale-95"
            >
              <Mail className="w-4 h-4 text-[#F7B538] shrink-0" />
              <span className="hidden sm:inline">Bandeja de Correos</span>
            </button>
          )}

          {/* Notifications Center */}
          <div className="relative">
            <button
              onClick={() => {
                setShowNotificationsDropdown(!showNotificationsDropdown);
                if (!showNotificationsDropdown) markNotificationsAsRead();
              }}
              title="Notificaciones en la aplicación"
              className="relative min-h-[44px] min-w-[44px] flex items-center justify-center p-2 text-white hover:text-[#FFF7EF] hover:bg-white/15 rounded-xl border border-transparent hover:border-white/20 transition-colors cursor-pointer active:scale-95"
            >
              <Bell className="w-4 h-4 text-white" />
              {unreadNotificationsCount > 0 && (
                <span className="absolute top-2 right-2 w-2 h-2 rounded-full bg-[#E8512F] ring-2 ring-[#2D1B4E]" />
              )}
            </button>

            {showNotificationsDropdown && (
              <div className="fixed sm:absolute right-3 sm:right-0 top-16 sm:top-auto sm:mt-2 w-[calc(100vw-24px)] max-w-sm sm:w-96 bg-white border border-[#493447]/15 rounded-2xl shadow-xl py-2 z-50 animate-in fade-in slide-in-from-top-2 text-[#4A3F55]">
                <div className="px-4 py-2 border-b border-[#493447]/10 flex items-center justify-between">
                  <span className="font-heading font-bold text-sm text-[#2D1B4E]">Notificaciones</span>
                  <span className="text-xs text-[#4A3F55]/70">Sistema y Correo</span>
                </div>
                <div className="max-h-80 overflow-y-auto divide-y divide-[#493447]/5">
                  {(() => {
                    const visibleNotifications = filterVisibleNotificationsForUi(
                      notifications,
                      currentUser
                    );
                    if (visibleNotifications.length === 0) {
                      return (
                        <div className="p-4 text-center text-xs text-[#4A3F55]/70">
                          No hay notificaciones recientes.
                        </div>
                      );
                    }
                    return visibleNotifications.slice(0, 6).map((n) => (
                      <div
                        key={n.id}
                        onClick={() => {
                          if (currentUser.role === 'admin' && n.emailSimulated) {
                            openEmailDrawer(n);
                          }
                          setShowNotificationsDropdown(false);
                        }}
                        className={`p-3 text-xs hover:bg-[#FFF7EF] cursor-pointer transition-colors ${
                          !n.read ? 'bg-[#FFD3BF]/15' : ''
                        }`}
                      >
                        <div className="flex items-center justify-between mb-1">
                          <span className="font-semibold text-[#2D1B4E]">{n.title}</span>
                          <span className="text-[10px] text-[#4A3F55]/60">
                            {new Date(n.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                          </span>
                        </div>
                        <p className="text-[#4A3F55] leading-relaxed">{n.message}</p>
                        {currentUser.role === 'admin' && n.emailSimulated && (
                          <div className="mt-1.5 flex items-center gap-1 text-[11px] text-[#BF3A1B] font-medium">
                            <Mail className="w-3 h-3" />
                            <span>Ver correo enviado</span>
                          </div>
                        )}
                      </div>
                    ));
                  })()}
                </div>
              </div>
            )}
          </div>

          {/* Admin Profile Shortcut Button (Visible on Admin Role) */}
          {currentUser.role === 'admin' && (
            <button
              onClick={openProfileModal}
              title="Gestionar mi perfil directivo y canales de recepción de Asesoría 1:1"
              className="min-h-[44px] flex items-center gap-1.5 px-3 py-2 text-xs font-bold text-[#2D1B4E] bg-[#F7B538] hover:bg-[#F5A623] border border-[#F7B538] rounded-xl transition-all whitespace-nowrap cursor-pointer shadow-xs active:scale-95"
            >
              <UserCheck className="w-4 h-4 text-[#2D1B4E] shrink-0" />
              <span className="hidden sm:inline">Mi Perfil</span>
              <span className="sm:hidden">Perfil</span>
            </button>
          )}

          {/* User Switcher Dropdown */}
          <div className="relative">
            <button
              onClick={() => setShowUserDropdown(!showUserDropdown)}
              className="min-h-[44px] flex items-center gap-2 pl-2 pr-2.5 sm:pr-3 py-1.5 bg-white/10 hover:bg-white/20 border border-white/20 rounded-xl transition-colors cursor-pointer text-left shadow-xs active:scale-95"
            >
              <div className="w-7 h-7 sm:w-8 sm:h-8 rounded-full bg-[#2D1B4E] border border-white/25 text-[#F7B538] flex items-center justify-center text-xs font-bold overflow-hidden shrink-0">
                {currentUser.avatarUrl ? (
                  <img
                    src={currentUser.avatarUrl}
                    alt={currentUser.name}
                    className="w-full h-full object-cover"
                    referrerPolicy="no-referrer"
                  />
                ) : (
                  currentUser.name.charAt(0)
                )}
              </div>
              <div className="flex flex-col min-w-0">
                <span className="text-xs font-bold text-white leading-tight truncate max-w-[90px] xs:max-w-[120px] sm:max-w-[140px]">
                  {currentUser.name}
                </span>
                <span className="text-[10px] text-[#FFD3BF] font-semibold leading-tight truncate max-w-[90px] xs:max-w-[120px] sm:max-w-[140px]">
                  {roleLabels[currentUser.role]}
                </span>
              </div>
              <ChevronDown className="w-3.5 h-3.5 text-white/80 shrink-0" />
            </button>

            {showUserDropdown && (
              <div className="fixed sm:absolute right-3 sm:right-0 top-16 sm:top-auto sm:mt-2 w-[calc(100vw-24px)] max-w-xs sm:w-80 bg-white border border-[#493447]/15 rounded-2xl shadow-xl py-2 z-50 animate-in fade-in slide-in-from-top-2">
                {/* Profile Information Card (Private & Isolated) */}
                <div className="p-3.5 bg-gradient-to-b from-[#FFF7EF] to-white border-b border-[#493447]/10">
                  <div className="flex items-start gap-2.5">
                    <div className="w-10 h-10 rounded-full bg-[#2D1B4E] border border-white/30 text-[#F7B538] flex items-center justify-center text-sm font-bold overflow-hidden shrink-0 shadow-xs">
                      {currentUser.avatarUrl ? (
                        <img
                          src={currentUser.avatarUrl}
                          alt={currentUser.name}
                          className="w-full h-full object-cover"
                          referrerPolicy="no-referrer"
                        />
                      ) : (
                        currentUser.name.charAt(0)
                      )}
                    </div>
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <span className="text-[#2D1B4E] font-extrabold text-sm truncate">
                          {currentUser.name}
                        </span>
                        <span
                          className={`text-[9px] px-1.5 py-0.5 rounded uppercase font-bold shrink-0 ${
                            roleBadges[currentUser.role]?.bg || 'bg-[#FFD3BF] text-[#BF3A1B]'
                          }`}
                        >
                          {roleBadges[currentUser.role]?.text || 'Líder'}
                        </span>
                      </div>
                      <p className="text-[11px] font-medium text-[#4A3F55] truncate">
                        {currentUser.position || 'Líder'}
                      </p>
                      <p className="text-[10px] text-[#4A3F55]/70 truncate">
                        {currentUser.companyName}
                        {currentUser.area ? ` · ${currentUser.area}` : ''}
                      </p>
                    </div>
                  </div>

                  {/* Contact & Context Details */}
                  <div className="mt-2.5 pt-2 border-t border-[#493447]/10 space-y-1 text-[11px]">
                    <div className="flex items-center justify-between text-[#4A3F55]/80">
                      <span className="text-[#4A3F55]/60 text-[10px]">Correo:</span>
                      <span className="font-medium text-[#2D1B4E] truncate max-w-[170px]" title={currentUser.email}>
                        {currentUser.email}
                      </span>
                    </div>
                    <div className="flex items-center justify-between text-[#4A3F55]/80">
                      <span className="text-[#4A3F55]/60 text-[10px]">WhatsApp:</span>
                      <span className="font-medium text-[#2D1B4E] truncate max-w-[170px]">
                        {currentUser.whatsapp || 'No registrado'}
                      </span>
                    </div>
                    {currentUser.role === 'leader' && currentUser.directReports !== undefined && (
                      <div className="flex items-center justify-between text-[#4A3F55]/80">
                        <span className="text-[#4A3F55]/60 text-[10px]">Personas a cargo:</span>
                        <span className="font-medium text-[#2D1B4E]">
                          {currentUser.directReports} colaboradores
                        </span>
                      </div>
                    )}
                  </div>

                  {/* Confidentiality Guarantee */}
                  <div className="mt-2.5 px-2 py-1 bg-white rounded-lg border border-[#493447]/10 flex items-center gap-1.5 text-[10px] text-[#2D1B4E]/80">
                    <ShieldCheck className="w-3.5 h-3.5 text-[#F7B538] shrink-0" />
                    <span className="truncate font-medium">Espacio 100% privado y confidencial</span>
                  </div>
                </div>

                {/* Optional Developer Profile Testing Switcher: Strictly restricted to Admin only */}
                {currentUser.role === 'admin' && (
                  <div className="border-b border-[#493447]/10 py-1.5">
                    <div className="px-3 py-1">
                      <p className="text-[10px] font-bold text-[#4A3F55]/70 uppercase tracking-wider">
                        Modo Pruebas (Solo Administrador):
                      </p>
                    </div>
                    <div className="max-h-36 overflow-y-auto py-1">
                      {allUsers.map((u) => (
                        <button
                          key={u.id}
                          onClick={() => {
                            switchUser(u.id);
                            setShowUserDropdown(false);
                          }}
                          className={`w-full px-3 py-1.5 text-left text-xs flex items-center justify-between hover:bg-[#FFF7EF] transition-colors cursor-pointer ${
                            u.id === currentUser.id ? 'bg-[#FFD3BF]/20 font-semibold' : ''
                          }`}
                        >
                          <div className="flex flex-col truncate pr-2">
                            <span className="text-[#2D1B4E] truncate font-medium text-[11px]">{u.name}</span>
                            <span className="text-[9px] text-[#4A3F55]/70 truncate">
                              {u.position} · {u.companyName}
                            </span>
                          </div>
                          <span
                            className={`text-[9px] px-1.5 py-0.5 rounded uppercase font-bold shrink-0 ${
                              roleBadges[u.role]?.bg || ''
                            }`}
                          >
                            {roleBadges[u.role]?.text || ''}
                          </span>
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                {/* Bottom Actions */}
                <div className="border-t border-[#493447]/10 pt-1 px-2 mt-1 space-y-0.5">
                  <button
                    onClick={() => {
                      setShowUserDropdown(false);
                      if (currentUser.role === 'admin') {
                        openProfileModal();
                      } else {
                        openLeaderProfileModal();
                      }
                    }}
                    className="w-full flex items-center gap-1.5 px-3 py-2 text-xs font-semibold text-[#BF3A1B] hover:bg-[#FFD3BF]/30 rounded-lg transition-colors cursor-pointer"
                  >
                    <UserCheck className="w-3.5 h-3.5 text-[#BF3A1B]" />
                    <span>Actualizar perfil</span>
                  </button>
                  <button
                    onClick={() => {
                      setShowUserDropdown(false);
                      logout();
                    }}
                    className="w-full flex items-center gap-1.5 px-3 py-2 text-xs font-semibold text-red-600 hover:bg-red-50 rounded-lg transition-colors cursor-pointer"
                  >
                    <LogOut className="w-3.5 h-3.5 text-red-500" />
                    <span>Cerrar sesión</span>
                  </button>
                </div>
              </div>
            )}
          </div>

          {/* Logout Button (Directly visible on the header bar) */}
          <button
            onClick={logout}
            title="Cerrar sesión y volver a la pantalla de acceso Ciruela Noche"
            className="min-h-[44px] flex items-center gap-1.5 px-2.5 sm:px-3 py-2 text-xs font-semibold text-white bg-white/10 hover:bg-[#BF3A1B]/30 hover:border-[#BF3A1B] border border-white/20 rounded-xl transition-colors whitespace-nowrap cursor-pointer shadow-xs active:scale-95"
          >
            <LogOut className="w-4 h-4 text-[#F7B538]" />
            <span className="hidden sm:inline">Cerrar sesión</span>
          </button>
        </div>
      </div>
    </header>
  );
};
