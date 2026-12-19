interface Window {
    AuthManager?: any;
    InventoryManager?: any;
    AnalyticsManager?: any;
    ClientesFrecuentes?: any;
    DeliveryNote?: any;
    InvoiceRenderer?: any;
    RecipeCalculator?: any;
    SalesManager?: any;
    Combos?: any;
    PAYMENT_METHOD_ROWS?: Array<{ key: string; label: string; icon: string; cssClass: string }>;
    bcvRate?: number;
    bcvEurRate?: number;
    escapeHtml?: (str: any) => string;
    checkRolePermission?: (role: string, action: string) => boolean;
    validateStockAdjustment?: (currentStock: number | string, changeAmount: number | string) => { allowed: boolean; newStock: number };
    calculateTotals?: (sales?: any[], expenses?: any[]) => any;
    paymentMethodOfSale?: (sale: any) => any;
    groupSalesByPaymentMethod?: (sales: any[]) => any;
    productNameParts?: (name: string) => any;
    bsPriceParts?: (n: number) => any;
    qrcode?: any;
    AgentManager?: any;
    AudioManager?: any;
    ServerClock?: any;
    ShareManager?: any;
    SupabaseManager?: any;
    Supervisor?: any;
    WifiManager?: any;
    bcrypt?: any;
    electronAPI?: any;
    __openAbout?: () => void;
    webkitAudioContext?: typeof AudioContext;
}

declare function escapeHtml(str: any): string;
