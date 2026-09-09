import { useState } from 'react';
import type { FormEvent } from 'react';
import { Alert, Box, Button, CircularProgress, Stack, TextField, Typography } from '@mui/material';
import SendRoundedIcon from '@mui/icons-material/SendRounded';

export const FeedbackForm = () => {
  const [pending, setPending] = useState(false);
  const [result, setResult] = useState<'idle' | 'success' | 'error'>('idle');

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (pending) return;
    const form = event.currentTarget;
    const data = new FormData(form);
    setPending(true);
    setResult('idle');
    try {
      const response = await fetch('/api/feedback', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          name: data.get('name'),
          email: data.get('email'),
          message: data.get('message'),
          website: data.get('website'),
        }),
      });
      if (!response.ok) throw new Error('feedback rejected');
      form.reset();
      setResult('success');
    } catch {
      setResult('error');
    } finally {
      setPending(false);
    }
  };

  return (
    <Box component="form" onSubmit={submit} noValidate sx={{ width: '100%' }}>
      <Stack spacing={2}>
        <Stack direction={{ xs: 'column', sm: 'row' }} spacing={2}>
          <TextField name="name" label="Как к вам обращаться" inputProps={{ maxLength: 80 }} fullWidth />
          <TextField name="email" type="email" label="Email для ответа" inputProps={{ maxLength: 254 }} fullWidth />
        </Stack>
        <TextField name="message" label="Сообщение" required multiline minRows={4} inputProps={{ minLength: 10, maxLength: 2000 }} fullWidth />
        <Box sx={{ position: 'absolute', width: 1, height: 1, overflow: 'hidden', clipPath: 'inset(50%)' }} aria-hidden="true">
          <label>Website<input name="website" tabIndex={-1} autoComplete="off" /></label>
        </Box>
        {result === 'success' && <Alert severity="success">Спасибо! Сообщение принято.</Alert>}
        {result === 'error' && <Alert severity="error">Не получилось отправить. Попробуйте позже или напишите на support@watch.net.ru.</Alert>}
        <Stack direction={{ xs: 'column', sm: 'row' }} alignItems={{ xs: 'stretch', sm: 'center' }} spacing={2}>
          <Button type="submit" variant="contained" disabled={pending} endIcon={pending ? <CircularProgress size={18} color="inherit" /> : <SendRoundedIcon />} sx={{ minHeight: 50, px: 3 }}>
            {pending ? 'Отправляем…' : 'Отправить'}
          </Button>
          <Typography variant="caption" sx={{ color: 'rgba(255,255,255,.48)', fontStyle: 'italic' }}>Не отправляйте пароли, токены и приватные ссылки на видео.</Typography>
        </Stack>
      </Stack>
    </Box>
  );
};
