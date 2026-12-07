import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { RouterProvider } from '@tanstack/react-router'
import { BarreiraErroWeb, iniciarMonitoramentoWeb } from './monitoramento'
import { criarRoteador } from './rotas'
import './tema.css'

iniciarMonitoramentoWeb()

const queryClient = new QueryClient()
const router = criarRoteador()

declare module '@tanstack/react-router' {
  interface Register { router: typeof router }
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <BarreiraErroWeb>
      <QueryClientProvider client={queryClient}>
        <RouterProvider router={router} />
      </QueryClientProvider>
    </BarreiraErroWeb>
  </StrictMode>,
)
