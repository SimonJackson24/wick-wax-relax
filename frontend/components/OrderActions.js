import React, { useState } from 'react';
import {
  Button,
  Menu,
  MenuItem,
  ListItemIcon,
  ListItemText,
  Box,
  useTheme,
  useMediaQuery,
  Snackbar,
  Alert
} from '@mui/material';
import MoreVertIcon from '@mui/icons-material/MoreVert';
import ReplayIcon from '@mui/icons-material/Replay';
import LocalShippingIcon from '@mui/icons-material/LocalShipping';
import ReceiptIcon from '@mui/icons-material/Receipt';
import FileDownloadIcon from '@mui/icons-material/FileDownload';
import { useRouter } from 'next/router';

const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';

const OrderActions = ({ order, onViewDetails }) => {
  const theme = useTheme();
  const isMobile = useMediaQuery(theme.breakpoints.down('sm'));
  const router = useRouter();
  const [anchorEl, setAnchorEl] = useState(null);
  const [reordering, setReordering] = useState(false);
  const [snackbar, setSnackbar] = useState({ open: false, message: '', severity: 'success' });

  const handleMenuOpen = (event) => {
    setAnchorEl(event.currentTarget);
  };

  const handleMenuClose = () => {
    setAnchorEl(null);
  };

  const handleReorder = async () => {
    handleMenuClose();

    if (!order || !order.id) {
      setSnackbar({
        open: true,
        message: 'This order cannot be reordered because it is not available.',
        severity: 'warning'
      });
      return;
    }

    if (reordering) {
      return;
    }

    setReordering(true);
    try {
      const response = await fetch(`${API_BASE}/api/orders/${order.id}/reorder`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' }
      });

      if (!response.ok) {
        throw new Error(`Reorder request failed with status ${response.status}`);
      }

      const payload = await response.json().catch(() => null);
      const newOrder = payload && (payload.order || payload);
      const newOrderId = newOrder && newOrder.id;

      setSnackbar({
        open: true,
        message: newOrderId
          ? `A new order (${newOrder.external_id || newOrderId}) has been created from order ${order.external_id || order.id}.`
          : 'Order items have been copied into a new order.',
        severity: 'success'
      });

      if (newOrderId) {
        router.push(`/orders/${newOrderId}`);
      }
    } catch (error) {
      console.error('Error reordering:', error);
      setSnackbar({
        open: true,
        message: 'Failed to reorder. Please try again.',
        severity: 'error'
      });
    } finally {
      setReordering(false);
    }
  };

  const handleTrackOrder = () => {
    // Implement tracking functionality
    if (order.tracking_number) {
      // Open Royal Mail tracking in new tab
      const trackingUrl = `https://www.royalmail.com/track-your-item#/tracking-details/${order.tracking_number}`;
      window.open(trackingUrl, '_blank');
    } else {
      setSnackbar({
        open: true,
        message: 'No tracking number available for this order.',
        severity: 'warning'
      });
    }
    handleMenuClose();
  };

  const handleDownloadInvoice = async () => {
    try {
      const response = await fetch(`http://localhost:3001/api/export/invoice/${order.id}`, {
        method: 'GET',
        credentials: 'include'
      });

      if (!response.ok) {
        throw new Error('Failed to download invoice');
      }

      const blob = await response.blob();
      const url = window.URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `invoice-${order.external_id}.pdf`;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      window.URL.revokeObjectURL(url);

      setSnackbar({
        open: true,
        message: 'Invoice downloaded successfully',
        severity: 'success'
      });
    } catch (error) {
      console.error('Error downloading invoice:', error);
      setSnackbar({
        open: true,
        message: 'Failed to download invoice',
        severity: 'error'
      });
    }
    handleMenuClose();
  };

  const handleViewDetails = () => {
    onViewDetails(order);
    handleMenuClose();
  };

  const handleCloseSnackbar = () => {
    setSnackbar({ ...snackbar, open: false });
  };

  const canTrack = order.status === 'SHIPPED' || order.status === 'DELIVERED';
  const canReorder = order.status !== 'PENDING' && order.status !== 'PROCESSING';

  return (
    <>
      <Box sx={{ display: 'flex', gap: 1, flexWrap: 'wrap' }}>
        {/* Primary Actions */}
        <Button
          variant="outlined"
          size="small"
          onClick={handleViewDetails}
          sx={{
            borderRadius: theme.shape.borderRadius,
            textTransform: 'none',
            fontWeight: 500,
          }}
        >
          View Details
        </Button>

        {/* Track Order Button (if applicable) */}
        {canTrack && (
          <Button
            variant="outlined"
            size="small"
            startIcon={<LocalShippingIcon />}
            onClick={handleTrackOrder}
            sx={{
              borderRadius: theme.shape.borderRadius,
              textTransform: 'none',
              fontWeight: 500,
            }}
          >
            {isMobile ? 'Track' : 'Track Order'}
          </Button>
        )}

        {/* More Actions Menu */}
        <Button
          variant="outlined"
          size="small"
          onClick={handleMenuOpen}
          startIcon={<MoreVertIcon />}
          sx={{
            borderRadius: theme.shape.borderRadius,
            textTransform: 'none',
            fontWeight: 500,
          }}
        >
          More
        </Button>
      </Box>

      {/* Actions Menu */}
      <Menu
        anchorEl={anchorEl}
        open={Boolean(anchorEl)}
        onClose={handleMenuClose}
        anchorOrigin={{
          vertical: 'bottom',
          horizontal: 'right',
        }}
        transformOrigin={{
          vertical: 'top',
          horizontal: 'right',
        }}
      >
        <MenuItem onClick={handleReorder} disabled={!canReorder || reordering}>
          <ListItemIcon>
            <ReplayIcon fontSize="small" />
          </ListItemIcon>
          <ListItemText>Reorder Items</ListItemText>
        </MenuItem>

        <MenuItem onClick={handleTrackOrder} disabled={!canTrack}>
          <ListItemIcon>
            <LocalShippingIcon fontSize="small" />
          </ListItemIcon>
          <ListItemText>Track Package</ListItemText>
        </MenuItem>

        <MenuItem onClick={handleDownloadInvoice}>
          <ListItemIcon>
            <ReceiptIcon fontSize="small" />
          </ListItemIcon>
          <ListItemText>Download Invoice</ListItemText>
        </MenuItem>
      </Menu>

      {/* Snackbar for notifications */}
      <Snackbar
        open={snackbar.open}
        autoHideDuration={4000}
        onClose={handleCloseSnackbar}
        anchorOrigin={{ vertical: 'bottom', horizontal: 'right' }}
      >
        <Alert onClose={handleCloseSnackbar} severity={snackbar.severity} sx={{ width: '100%' }}>
          {snackbar.message}
        </Alert>
      </Snackbar>
    </>
  );
};

export default OrderActions;
