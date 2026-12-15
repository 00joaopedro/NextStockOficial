import { storefrontRuntime } from '../config/storefront-runtime';
import { StorefrontStatus, SystemMode } from '@prisma/client';
import type { BillingEntitlement } from '../billing/billing-entitlement.service';

export function storefrontAvailability(
  store: {
    status: StorefrontStatus;
    branch?: { isActive: boolean };
    tenant?: { mode: SystemMode };
  } | null,
  entitlement: BillingEntitlement | null,
  readEnabled = storefrontRuntime().publicReadEnabled,
) {
  if (!store)
    return {
      available: false,
      code: 'NOT_FOUND',
      message: 'Configure a loja pública desta filial.',
    };
  if (store.status !== StorefrontStatus.active)
    return {
      available: false,
      code: 'NOT_PUBLISHED',
      message: 'Publique a loja para liberar o link.',
    };
  if (store.branch?.isActive === false)
    return {
      available: false,
      code: 'INACTIVE_BRANCH',
      message: 'A filial está inativa.',
    };
  if (store.tenant?.mode === SystemMode.visualizacao)
    return {
      available: false,
      code: 'PREVIEW',
      message: 'O modo de visualização não publica lojas reais.',
    };
  if (!readEnabled)
    return {
      available: false,
      code: 'DISABLED',
      message: 'A loja pública está desativada na configuração do servidor.',
    };
  const allowed =
    entitlement?.allowed &&
    (entitlement.subscription ||
      entitlement.reason === 'ROLLOUT_ENFORCEMENT_DISABLED' ||
      entitlement.reason === 'SPECIAL_PLAN');
  const billingMessages: Record<string, string> = {
    NO_SUBSCRIPTION:
      'Esta empresa não possui uma assinatura autorizada para publicar a loja.',
    TRIAL_EXPIRED:
      'O período de teste desta empresa terminou. Confira a assinatura no Perfil.',
    PAST_DUE: 'A assinatura desta empresa possui pagamento pendente.',
    SUBSCRIPTION_EXPIRED: 'A assinatura desta empresa está vencida.',
    SUBSCRIPTION_CANCELED:
      'A assinatura desta empresa foi cancelada ou o período pago terminou.',
    SUBSCRIPTION_PENDING: 'A assinatura desta empresa aguarda confirmação.',
  };
  if (!allowed)
    return {
      available: false,
      code: entitlement?.reason || 'BILLING_UNAVAILABLE',
      message:
        billingMessages[entitlement?.reason || ''] ||
        'Acesso público não autorizado para esta empresa. Confira a assinatura no Perfil.',
    };
  return {
    available: true,
    code: 'AVAILABLE',
    message: 'Loja disponível para clientes.',
  };
}
