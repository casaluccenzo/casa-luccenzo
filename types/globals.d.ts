interface Window {
    AuthManager?: any;
    InventoryManager?: any;
    Combos?: any;
    checkRolePermission?: (role: string, action: string) => boolean;
    validateStockAdjustment?: (currentStock: number | string, changeAmount: number | string) => { allowed: boolean; newStock: number };
}
