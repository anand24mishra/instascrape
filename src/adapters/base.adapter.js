export class BaseAdapter {
  async search(query, context) {
    throw new Error("search() not implemented");
  }

  async getProduct(productId, context) {
    throw new Error("getProduct() not implemented");
  }
}
