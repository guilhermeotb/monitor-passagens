import { Column, Entity, PrimaryColumn } from 'typeorm';

/**
 * Um horario agendado que ja rodou, tipo "2026-08-05 14:00". Serve para o
 * app recuperar as consultas perdidas enquanto o PC estava desligado sem
 * repetir a mesma recuperacao a cada reinicio.
 */
@Entity('runs')
export class Run {
  /* 40: os slots de relatorio de horario sao mais longos que os da agenda
     ("report 2026-08-05 #3 09:00"). */
  @PrimaryColumn({ type: 'varchar', length: 40 })
  slot_key: string;

  @Column({ type: 'datetime', precision: 3 })
  ran_at: Date;
}
