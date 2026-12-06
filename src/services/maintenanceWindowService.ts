import { apiService } from './apiService';

// Admin API wrapper for maintenance windows (alert suppression). All calls go through apiService.
export interface MaintenanceWindow {
  id: string;
  agent_device_id: string | null;
  starts_at: string;
  ends_at: string;
  reason: string;
}

interface Envelope<T> { success: boolean; data?: T; message?: string; errors?: string[] }

export const maintenanceWindowService = {
  async list(agentDeviceId: string): Promise<MaintenanceWindow[]> {
    const res = await apiService.get<Envelope<MaintenanceWindow[]>>(
      `/admin/maintenance-windows?agent_device_id=${encodeURIComponent(agentDeviceId)}`
    );
    return res.data || [];
  },
  async create(input: { agent_device_id: string; starts_at: string; ends_at: string; reason: string }): Promise<void> {
    await apiService.post('/admin/maintenance-windows', input);
  },
  async cancel(id: string): Promise<void> {
    await apiService.post(`/admin/maintenance-windows/${encodeURIComponent(id)}/cancel`, {});
  },
};
