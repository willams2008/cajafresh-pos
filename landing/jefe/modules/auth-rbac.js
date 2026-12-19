/**
 * boss-multi/modules/auth-rbac.js
 * Sistema de 5 Roles (boss, admin, almacen, auditor, cashier) y control de permisos para /jefe.
 */
(function (window, document) {
    'use strict';

    const ROLE_PERMISSIONS = {
        boss: ['*'],
        admin: [
            'panel.read', 'pos.sell', 'cajas.read', 'inventory.read', 'inventory.write',
            'inventory.delete', 'performance.read', 'employees.read', 'transfers.manage', 'stores.manage',
            'expenses.write'
        ],
        almacen: [
            'inventory.read', 'inventory.write', 'transfers.manage'
        ],
        auditor: [
            'panel.read', 'cajas.read', 'inventory.read', 'performance.read', 'employees.read', 'audit.readonly'
        ],
        cashier: [
            'pos.sell', 'cajas.read'
        ]
    };

    const ROLE_META = {
        boss: { label: 'DUEÑO', bg: '#141413', color: '#F7F6F2', homeTab: 'panel' },
        admin: { label: 'ENCARGADO', bg: '#1D4ED8', color: '#FFFFFF', homeTab: 'panel' },
        almacen: { label: 'ALMACÉN', bg: '#3F3F3B', color: '#FFFFFF', homeTab: 'inventory' },
        auditor: { label: 'AUDITOR · SOLO LECTURA', bg: '#0369A1', color: '#FFFFFF', homeTab: 'panel' },
        cashier: { label: 'CAJERO', bg: '#059669', color: '#FFFFFF', homeTab: 'sell' }
    };

    function normalizeRole(rawRole) {
        const r = String(rawRole || 'boss').toLowerCase().trim();
        if (r === 'boss' || r === 'jefe' || r === 'dueño' || r === 'dueno' || r === 'owner' || r === 'superadmin') return 'boss';
        if (r === 'admin' || r === 'administrador' || r === 'encargado' || r === 'gerente' || r === 'manager') return 'admin';
        if (r === 'almacen' || r === 'warehouse' || r === 'deposito' || r === 'depósito') return 'almacen';
        if (r === 'auditor' || r === 'contador' || r === 'accountant' || r === 'readonly') return 'auditor';
        if (r === 'cashier' || r === 'cajero' || r === 'vendedor' || r === 'seller') return 'cashier';
        return 'boss';
    }

    function can(permission, roleOverride) {
        const role = normalizeRole(roleOverride || sessionStorage.getItem('boss_role') || 'boss');
        const perms = ROLE_PERMISSIONS[role] || [];
        return perms.includes('*') || perms.includes(permission);
    }

    function getMeta(role) {
        return ROLE_META[normalizeRole(role)] || ROLE_META.boss;
    }

    function applyRoleRestrictions(roleOverride) {
        const role = normalizeRole(roleOverride || sessionStorage.getItem('boss_role') || 'boss');
        const meta = getMeta(role);

        const roleBadge = document.getElementById('hdr-role-badge');
        if (roleBadge) {
            roleBadge.textContent = meta.label;
            roleBadge.style.background = meta.bg;
            roleBadge.style.color = meta.color;
            roleBadge.style.display = 'inline-block';
        }

        const tabRules = {
            panel: can('panel.read', role),
            sell: can('pos.sell', role),
            pos: can('cajas.read', role),
            inventory: can('inventory.read', role),
            performance: can('performance.read', role),
            employees: can('employees.read', role),
            transfers: can('transfers.manage', role)
        };

        document.querySelectorAll('.bottom-nav .nav-item[data-tab], #boss-more-drawer .more-drawer-item[data-tab]').forEach((el) => {
            const tab = el.getAttribute('data-tab');
            if (!tab) return;
            const allowed = tabRules[tab] !== false;
            el.style.display = allowed ? '' : 'none';
        });

        // Ocultar botón "Más" si ninguna de sus sub-opciones está disponible para el rol (ej. cajero)
        const moreBtn = document.getElementById('nav-item-more');
        if (moreBtn) {
            const hasMoreOpt = tabRules.performance || tabRules.employees || tabRules.transfers;
            moreBtn.style.display = hasMoreOpt ? '' : 'none';
        }

        // Ocultar acciones mutantes para Auditor (solo lectura) y roles sin permiso de edición
        const canManageStores = can('stores.manage', role);
        const addStoreBtn = document.querySelector('[onclick="openAddStoreModal()"]');
        if (addStoreBtn) addStoreBtn.style.display = canManageStores ? '' : 'none';

        const rateBtn = document.querySelector('[onclick="openRateModal()"]');
        if (rateBtn) rateBtn.style.display = can('stores.manage', role) ? '' : 'none';

        const editProdSaveBtn = document.getElementById('btn-save-product');
        if (editProdSaveBtn) editProdSaveBtn.style.display = can('inventory.write', role) ? '' : 'none';

        const delStoreBtn = document.querySelector('#detail-view [onclick^="deleteStore"]');
        if (delStoreBtn) delStoreBtn.style.display = can('stores.manage', role) ? '' : 'none';

        return meta;
    }

    window.BossRBAC = {
        ROLE_PERMISSIONS,
        ROLE_META,
        normalizeRole,
        can,
        getMeta,
        applyRoleRestrictions
    };
})(window, document);
