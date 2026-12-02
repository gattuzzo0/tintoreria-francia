from __future__ import annotations

import unittest

from api.orders_routes import invoice_created_window, invoice_list_params


class InvoiceListTests(unittest.TestCase):
    def test_month_window_crosses_year(self):
        start, end = invoice_created_window("month", 2026, 12)
        self.assertEqual(start, "2026-12-01T00:00:00-06:00")
        self.assertEqual(end, "2027-01-01T00:00:00-06:00")

    def test_year_window_ignores_month(self):
        start, end = invoice_created_window("year", 2026, 4)
        self.assertEqual(start, "2026-01-01T00:00:00-06:00")
        self.assertEqual(end, "2027-01-01T00:00:00-06:00")

    def test_all_has_no_window(self):
        self.assertIsNone(invoice_created_window("all", 2026, 4))
        self.assertIsNone(invoice_created_window("all", None, None))

    def test_pending_scopes(self):
        self.assertIsNone(invoice_list_params("month", False, 2026, 3))
        self.assertIsNone(invoice_list_params("month", True, 2026, 3))
        self.assertIsNone(invoice_list_params("year", True, 2026, None))
        self.assertIsNone(invoice_list_params("all", True, None, None))
        self.assertEqual(
            invoice_list_params("year", False, 2026, 3),
            "El año completo y todo el historial solo aplican a facturas pendientes",
        )
        self.assertEqual(invoice_list_params("year", True, None, None), "El año es obligatorio")
        self.assertEqual(invoice_list_params("month", True, 2026, None), "El mes y el año son obligatorios")
