import type { SystemId } from '../../../shared/index';
import { t } from '../i18n';

/** Nome de exibição do sistema no idioma atual. */
export const sysName = (id: SystemId) => t(`sys_${id}` as 'sys_crm');
export const SYSTEM_ORDER: SystemId[] = ['storefront', 'crm', 'erp', 'carrier'];
