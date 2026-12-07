import React from 'react';
import AlertDetailCard, { AlertDetailCardProps } from './AlertDetailCard';
import AlertTimeline from './AlertTimeline';
import AlertTableRow from './AlertTableRow';
import { AlertLayout } from '../../hooks/useAlertLayout';

/** Renders one alert in the chosen staff layout; all layouts come from the same describeAlert() output. */
const AlertListItem: React.FC<AlertDetailCardProps & { layout: AlertLayout }> = ({ layout, ...props }) => {
  if (layout === 'timeline') return <AlertTimeline {...props} />;
  if (layout === 'table') return <AlertTableRow {...props} />;
  return <AlertDetailCard {...props} />;
};

export default AlertListItem;
