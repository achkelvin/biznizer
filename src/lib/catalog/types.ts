export type CatalogProduct = {
  id: string;
  name: string;
  category: string;
  /** The category's id, or null when uncategorized. Optional so older cached copies still load. */
  categoryId?: string | null;
  price: number;
  /** What one unit costs to make (HPP), in rupiah. Optional so older cached copies still load; missing means 0. */
  cost?: number;
  stock: number;
  sku: string;
};
