import { StorefrontStatus, SystemMode } from '@prisma/client';
import type { BillingEntitlement } from '../billing/billing-entitlement.service';

export function storefrontAvailability(
  store: {
    status: StorefrontStatus;
    branch?: { isActive: boolean };
    tenant?: { mode: SystemMode };
  } | null,
  entitlement: BillingEntitlement | null,
  readEnabled = process.env.STOREFRONT_PUBLIC_READ_ENABLED !== 'false',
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
      entitlement.reason === 'ROLLOUT_ENFORCEMENT_DISABLED');
  if (!allowed)
    return {
      available: false,
      code: entitlement?.reason || 'BILLING_UNAVAILABLE',
      message:
        'Acesso público não autorizado pela assinatura: ' +
        (entitlement?.reason || 'indisponível') +
        '. Confira a assinatura no Perfil.',
    };
  return {
    available: true,
    code: 'AVAILABLE',
    message: 'Loja disponível para clientes.',
  };
}
