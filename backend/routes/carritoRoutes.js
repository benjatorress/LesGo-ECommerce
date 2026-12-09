import express from 'express';
import { getCart, syncCart, updateCartItem, clearCart, addCartItem, removeCartItem } from '../controllers/carritoController.js';
import { requireCustomer } from '../services/sessionService.js';

const router = express.Router();

router.get('/', requireCustomer, getCart);
router.post('/items', requireCustomer, addCartItem);
router.patch('/items/:idProducto', requireCustomer, updateCartItem);
router.delete('/items/:idProducto', requireCustomer, removeCartItem);
router.delete('/', requireCustomer, clearCart);
router.post('/', requireCustomer, syncCart);

export default router;
